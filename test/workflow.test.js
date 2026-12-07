import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { temporary, cleanup, testServer, oauth, rpc, repository } from './helpers.js';
import { addProject, readConfig, writeConfig, publicOrigin } from '../src/config.js';

test('authenticated MCP drives isolated edits, retries, inherited revisions, diff review, apply, cancellation and scope checks', async () => {
  const base = temporary('workflow-');
  const home = path.join(base, 'bridge');
  const project = path.join(base, '项目 with spaces');
  fs.mkdirSync(project);
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init'); git('config', 'core.autocrlf', 'false'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(project, 'hello.txt'), 'original\n');
  git('add', '.'); git('commit', '-m', 'Test fixture');
  fs.mkdirSync(path.join(project, 'subdir'));
  assert.throws(() => addProject('subdir', path.join(project, 'subdir'), home), /repository root/);
  addProject('demo', project, home);
  process.env.DUET_CODEX_BIN = path.join(repository, 'node_modules', 'codex-antigravity-handoff', 'test', 'fixtures', 'fake-codex.mjs');
  process.env.CODEX_HOME = path.join(base, 'fake-codex-home');
  const { createBridge } = await import('../src/bridge.js');
  const bridge = await createBridge(home);
  const server = await testServer(home, bridge);
  const { tokens } = await oauth(server);
  const call = async (name, args = {}) => {
    const response = await rpc(server.base, tokens.access_token, 'tools/call', { name, arguments: args });
    assert.equal(response.status, 200);
    const envelope = await response.json();
    if (envelope.error) throw new Error(envelope.error.message);
    if (envelope.result.isError) throw new Error(envelope.result.content[0].text);
    return JSON.parse(envelope.result.content[0].text);
  };
  try {
    const models = await call('codex_models');
    assert.equal(models.models[0].slug, 'cli-model');
    assert.deepEqual(models.models[0].efforts, ['low', 'medium', 'high']);
    await assert.rejects(call('ask_codex', { request_id: 'missing-model-01', project: 'demo', prompt: 'hello' }));
    await assert.rejects(call('ask_codex', { request_id: 'unknown-project-1', project: '../other', prompt: 'hello', model: 'cli-model', effort: 'low' }), /Unknown project/);
    await assert.rejects(call('ask_codex', { request_id: 'bad-effort-01', project: 'demo', prompt: 'hello', model: 'cli-model', effort: 'xhigh' }), /Thinking level/);
    assert.equal((await call('task_list')).length, 0);

    const input = { request_id: 'edit-request-01', project: 'demo', prompt: 'WRITE:hello.txt=first; WRITE:new.txt=added;', model: 'cli-model', effort: 'high', mode: 'isolated' };
    const [a, retry] = await Promise.all([call('ask_codex', input), call('ask_codex', input)]);
    assert.equal(a.task_id, retry.task_id);
    assert.equal((await call('task_list')).length, 1);
    await assert.rejects(call('ask_codex', { ...input, prompt: 'different task' }), /different arguments/);
    const done = await call('task_wait', { task_id: a.task_id, seconds: 20 });
    assert.equal(done.status, 'done', done.details);
    assert.equal(fs.readFileSync(path.join(project, 'hello.txt'), 'utf8'), 'original\n');
    assert.equal(fs.existsSync(path.join(project, 'new.txt')), false);
    const follow = await call('task_followup', { request_id: 'followup-request-01', task_id: a.task_id, prompt: 'WRITE:hello.txt=revised;' });
    const revised = await call('task_wait', { task_id: follow.task_id, seconds: 20 });
    assert.equal(revised.status, 'done', revised.details);
    assert.equal(revised.model, 'cli-model');
    assert.equal(revised.effort, 'high');
    assert.match(revised.details, /resume=fake-thread-1/);
    const firstPage = await call('task_diff', { task_id: follow.task_id, length: 10 });
    assert.equal(firstPage.complete, false);
    const rest = await call('task_diff', { task_id: follow.task_id, offset: firstPage.next_offset });
    assert.match(firstPage.diff + rest.diff, /\+revised/);
    const apply = { request_id: 'apply-request-01', task_id: follow.task_id };
    await call('task_apply', apply);
    await call('task_apply', apply); // retry after deletion must not apply twice
    assert.equal(fs.readFileSync(path.join(project, 'hello.txt'), 'utf8'), 'revised\n');
    assert.equal(fs.readFileSync(path.join(project, 'new.txt'), 'utf8'), 'added\n');
    assert.equal(git('diff', '--cached').trim(), '');
    await assert.rejects(call('task_followup', { request_id: 'closed-worktree-01', task_id: follow.task_id, prompt: 'again' }), /already applied/);

    const discard = await call('ask_codex', { ...input, request_id: 'discard-task-01', prompt: 'WRITE:discard.txt=discard me;' });
    await call('task_wait', { task_id: discard.task_id, seconds: 20 });
    await call('task_discard', { task_id: discard.task_id, request_id: 'discard-request-01' });
    assert.equal(fs.existsSync(path.join(project, 'discard.txt')), false);
    const slow = await call('ask_codex', { ...input, request_id: 'slow-request-01', mode: 'read-only', prompt: 'SLOW' });
    await call('task_cancel', { task_id: slow.task_id });
    const cancelled = await call('task_wait', { task_id: slow.task_id, seconds: 20 });
    assert.equal(cancelled.status, 'cancelled', cancelled.details);

    const config = readConfig(home);
    delete config.projects.demo; writeConfig(config, home);
    await assert.rejects(call('task_wait', { task_id: a.task_id }), /Unknown project/);
    assert.deepEqual(await call('task_list'), []);
  } finally {
    await server.close();
    const { hub } = await import('codex-antigravity-handoff/src/hub.js');
    const pids = hub().listTasks({ limit: 100 }).flatMap(t => [t.meta.runner_pid, t.meta.child_pid]).filter(Boolean);
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const deadline = Date.now() + 10000;
    // Let libuv release child process handles before deleting their Windows cwd.
    do { await new Promise(resolve => setTimeout(resolve, 100)); }
    while (pids.some(alive) && Date.now() < deadline);
    bridge.close();
    assert.equal(pids.some(alive), false, 'A test runner did not exit.');
    cleanup(base);
  }
});

test('public endpoint must be an HTTPS origin, except for loopback tests', () => {
  assert.equal(publicOrigin('http://127.0.0.1:43187'), 'http://127.0.0.1:43187');
  assert.equal(publicOrigin('https://example.com/'), 'https://example.com');
  for (const invalid of ['http://example.com', 'https://example.com/mcp', 'https://user:pass@example.com', 'https://example.com/?x=1']) assert.throws(() => publicOrigin(invalid));
});
