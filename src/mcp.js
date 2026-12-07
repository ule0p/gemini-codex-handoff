import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export const instructions = `Gemini Codex Handoff connects Gemini to the user's local Codex. Gemini plans, asks the user questions, reviews results and requests revisions; Codex implements.
Always call project_list to select a registered repository. For EVERY NEW TASK, if the user has not selected both Codex model and reasoning effort, call codex_models, show the available combinations and ask the user. Do not silently pick or reuse another task's selection. Same-task revisions via task_followup inherit model and effort unless the user changes them.
For code changes use ask_codex with mode=isolated; it starts from committed HEAD in a Git worktree. Uncommitted source files are not copied. Read-only mode is for analysis. Supply a fresh request_id for each mutation and reuse the identical ID and arguments only when retrying that operation.
ask_codex and task_followup return immediately with a task_id. Use task_wait in short intervals to show progress. A running task is not a failure. When done, inspect the result and diff (use task_diff to paginate large diffs), ask task_followup for fixes, and use task_apply only after the user has authorized applying the reviewed changes. task_discard permanently drops that worktree's uncommitted edits. Never claim success from merely starting a task. Never send secrets in prompts. These instructions apply in new conversations too.`;

export function makeMcp(bridge) {
  const server = new McpServer({ name: 'gemini-codex-handoff', title: 'Gemini Codex Handoff', version: '0.1.0' }, { instructions });
  const request = z.string().min(8).max(128).regex(/^[a-zA-Z0-9_-]+$/).describe('Unique operation ID, e.g. a UUID. Reuse exactly the same ID and arguments on a network retry.');
  const task = z.string().regex(/^t_[a-f0-9]{8}$/).describe('Task ID returned by this bridge.');
  const prompt = z.string().trim().min(1).max(60000);
  const model = z.string().min(1).max(120).describe('User-selected model from codex_models, or explicit default.');
  const effort = z.string().min(1).max(32).describe('User-selected reasoning level supported by the model, or explicit default.');
  function tool(name, title, description, schema, run, { read = false, destructive = false, idempotent = false, world = false } = {}) {
    server.registerTool(name, { title, description, inputSchema: schema,
      annotations: { readOnlyHint: read, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: world },
    }, async input => {
      try {
        const result = await run(input);
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
      } catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] }; }
    });
  }
  tool('project_list', 'List allowed projects', 'List the repositories the user registered locally. No arbitrary filesystem path is accepted.', {}, () => bridge.projects(), { read: true, idempotent: true });
  tool('codex_models', 'List Codex models and reasoning levels', 'Show this installed Codex CLI\'s current model catalog. Before every new task, ask the user for model and effort when either was not specified.', {}, () => bridge.models(), { read: true, idempotent: true });
  tool('ask_codex', 'Start a local Codex task', 'Start a task in a registered project. Both model and effort must be chosen by the user. isolated mode allows edits in a separate Git worktree; read-only mode requests analysis. Returns quickly with a task ID; poll task_wait.', {
    request_id: request, project: z.string().min(1).max(64), prompt, title: z.string().min(1).max(80).optional(), model, effort,
    mode: z.enum(['read-only', 'isolated']).default('read-only'),
  }, input => bridge.ask(input), { idempotent: true, world: true });
  tool('task_wait', 'Read task status, result and diff', 'Wait up to 20 seconds for a task. Return progress, effective model/effort, final result and modification summary. Poll again if still running.', {
    task_id: task, seconds: z.number().int().min(0).max(20).default(0),
  }, input => bridge.wait(input), { read: true, idempotent: true });
  tool('task_list', 'List Gemini Codex tasks', 'List recent Gemini tasks that still belong to allowed projects.', { limit: z.number().int().min(1).max(50).default(20) }, input => bridge.list(input), { read: true, idempotent: true });
  tool('task_diff', 'Read a task diff in pages', 'Read the recorded unified diff of a finished task. Continue from next_offset until complete before reviewing a large patch. No arbitrary file paths are accepted.', {
    task_id: task, offset: z.number().int().min(0).default(0), length: z.number().int().min(1).max(20000).default(20000),
  }, input => bridge.diff(input), { read: true, idempotent: true });
  tool('task_followup', 'Revise in the same Codex conversation', 'Continue a finished task in its existing Codex thread and worktree. Omit model and effort to inherit this task\'s choice. After five rounds obtain user approval to continue.', {
    request_id: request, task_id: task, prompt, model: model.optional(), effort: effort.optional(), user_approval: z.string().min(1).max(500).optional().describe('Only include the user\'s actual approval to extend the revision limit.'),
  }, input => bridge.followup(input), { idempotent: true, world: true });
  const finish = { request_id: request, task_id: task };
  tool('task_apply', 'Apply reviewed changes to the project', 'Apply the isolated worktree diff to the original repository working tree after the user authorized applying the reviewed changes. Does not commit or push. Preserves worktree on conflicts.', finish, input => bridge.apply(input), { destructive: true, idempotent: true });
  tool('task_discard', 'Discard an isolated worktree', 'Permanently delete this task\'s isolated worktree and its uncommitted edits. Only use when the user wants to discard them.', finish, input => bridge.discard(input), { destructive: true, idempotent: true });
  tool('task_cancel', 'Cancel a running task', 'Request cancellation of a task through the Windows-compatible runner control channel. The result reports whether cancellation has finished.', { task_id: task }, input => bridge.cancel(input), { destructive: true, idempotent: true });
  return server;
}
