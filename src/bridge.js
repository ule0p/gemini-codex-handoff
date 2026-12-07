import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readConfig, repositoryRoot } from './config.js';

const digest = (value) => {
  const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
  return crypto.createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
};

export async function createBridge(home) {
  const engineHome = path.join(home, 'engine');
  if (process.env.GEMINI_CODEX_ENGINE_LOADED && process.env.HANDOFF_HOME !== engineHome) throw new Error('Only one bridge data directory is supported per process.');
  process.env.HANDOFF_HOME = engineHome;
  process.env.GEMINI_CODEX_ENGINE_LOADED = '1';
  const [tasks, { hub }, models] = await Promise.all([
    import('codex-antigravity-handoff/src/tasks.js'),
    import('codex-antigravity-handoff/src/hub.js'),
    import('codex-antigravity-handoff/src/models.js'),
  ]);
  const h = hub();
  h.db.exec('CREATE TABLE IF NOT EXISTS gemini_requests (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, state TEXT NOT NULL, result TEXT);');
  const inFlight = new Map();

  function project(name) {
    const projects = readConfig(home).projects;
    if (!Object.hasOwn(projects, name)) throw new Error('Unknown project. Use project_list; only locally registered repositories are available.');
    const root = repositoryRoot(projects[name]);
    if (root !== projects[name]) throw new Error('The registered project path changed. Register it again locally.');
    return root;
  }

  function ownedTask(id) {
    const t = h.getTask(id);
    if (!t || t.from_agent !== 'gemini' || t.to_agent !== 'codex' || !t.meta.gemini_project) throw new Error('No Gemini task with that ID.');
    const root = project(t.meta.gemini_project);
    if (fs.realpathSync.native(t.cwd) !== root || (t.meta.worktree && fs.realpathSync.native(t.meta.worktree.root) !== root)) throw new Error('Task is outside its registered project.');
    return tasks.refresh(t);
  }

  function selection(model, effort) {
    if (!model || !effort) throw new Error('NOT STARTED: show codex_models and ask the user to choose both model and reasoning effort for this new task.');
    const catalog = models.codexModels();
    if (model !== 'default' && catalog?.length && !catalog.some(m => m.slug === model)) throw new Error('Model unavailable. Show codex_models and ask the user to choose again.');
    models.validate('codex', { model: model === 'default' ? null : model, effort: effort === 'default' ? null : effort });
  }

  async function once(id, operation, input, run) {
    const fingerprint = digest({ operation, input });
    const prior = h.db.prepare('SELECT * FROM gemini_requests WHERE id=?').get(id);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('request_id was already used for different arguments. Use a new ID for a new operation.');
      if (inFlight.has(id)) return inFlight.get(id);
      if (prior.state === 'done') return JSON.parse(prior.result);
      throw new Error(prior.state === 'failed' ? prior.result : 'A prior request may have started before the server stopped. Inspect task_list locally before issuing a new request; this retry will not start a duplicate.');
    }
    h.db.prepare('INSERT INTO gemini_requests(id,fingerprint,state) VALUES(?,?,?)').run(id, fingerprint, 'pending');
    const work = Promise.resolve().then(run).then(result => {
      h.db.prepare('UPDATE gemini_requests SET state=?,result=? WHERE id=?').run('done', JSON.stringify(result), id);
      return result;
    }).catch(error => {
      h.db.prepare('UPDATE gemini_requests SET state=?,result=? WHERE id=?').run('failed', error.message, id);
      throw error;
    }).finally(() => inFlight.delete(id));
    inFlight.set(id, work);
    return work;
  }

  const summarize = task => ({
    task_id: task.id, status: task.status, project: task.meta.gemini_project,
    model: task.options.model || task.meta.model || 'default',
    effort: task.options.effort || task.meta.effort || 'default',
    details: tasks.describe(task),
  });

  return {
    projects: () => Object.entries(readConfig(home).projects).map(([name, root]) => ({ name, root })),
    models: () => ({ models: models.codexModels() || [], details: models.formatOptions('codex'), rule: 'Ask the user to choose model and effort before each new task if they have not specified them. Revisions inherit this task\'s selection. An explicit default is also allowed.' }),
    async ask(input) {
      const root = project(input.project);
      selection(input.model, input.effort);
      const result = await once(input.request_id, 'ask', input, async () => {
        const task = await tasks.delegate({ from: 'gemini', to: 'codex', cwd: root, prompt: input.prompt, title: input.title, model: input.model, effort: input.effort, isolate: input.mode === 'isolated' });
        h.updateTask(task.id, { meta: { gemini_project: input.project } });
        return { task_id: task.id };
      });
      return summarize(ownedTask(result.task_id));
    },
    async followup(input) {
      const prior = ownedTask(input.task_id);
      const result = await once(input.request_id, 'followup', input, async () => {
        const task = await tasks.followUp({ from: 'gemini', taskId: prior.id, prompt: input.prompt,
          model: input.model || prior.options.model || prior.meta.model || 'default',
          effort: input.effort || prior.options.effort || prior.meta.effort || 'default',
          user_approval: input.user_approval,
        });
        h.updateTask(task.id, { meta: { gemini_project: prior.meta.gemini_project } });
        return { task_id: task.id };
      });
      return summarize(ownedTask(result.task_id));
    },
    async wait({ task_id, seconds = 0 }) {
      ownedTask(task_id);
      await tasks.waitFor(task_id, seconds);
      return summarize(ownedTask(task_id));
    },
    diff({ task_id, offset = 0, length = 20000 }) {
      const t = ownedTask(task_id);
      if (['queued', 'running'].includes(t.status)) throw new Error('Wait until the task finishes before reviewing its diff.');
      const file = path.join(engineHome, 'jobs', t.id, 'changes.diff');
      if (!fs.existsSync(file)) return { task_id, diff: '', complete: true, note: 'No recorded diff. Check task_wait for collection errors or a no-changes result.' };
      const diff = fs.readFileSync(file, 'utf8');
      return { task_id, diff: diff.slice(offset, offset + length), offset, next_offset: Math.min(offset + length, diff.length), total_characters: diff.length, complete: offset + length >= diff.length };
    },
    list({ limit = 20 } = {}) {
      return h.listTasks({ from: 'gemini', to: 'codex', limit }).flatMap(t => {
        try { return [summarize(ownedTask(t.id))]; } catch { return []; }
      });
    },
    async apply(input) {
      ownedTask(input.task_id);
      return once(input.request_id, 'apply', input, () => ({ details: tasks.applyTask(input.task_id) }));
    },
    async discard(input) {
      ownedTask(input.task_id);
      return once(input.request_id, 'discard', input, () => ({ details: tasks.discardTask(input.task_id) }));
    },
    async cancel({ task_id }) {
      ownedTask(task_id);
      await tasks.cancel(task_id);
      return summarize(ownedTask(task_id));
    },
    close: () => h.close(),
  };
}
