#!/usr/bin/env node
// Explicit local integration test. Uses the real Codex login and no public endpoint.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { defaultHome, addProject, readConfig } from '../src/config.js';
import { createBridge } from '../src/bridge.js';
import { testServer, oauth, rpc } from '../test/helpers.js';

const { values } = parseArgs({ options: { model: { type: 'string' }, effort: { type: 'string' }, home: { type: 'string' } } });
if (!values.model || !values.effort) throw new Error('Usage: node scripts/smoke-local.js --model <model> --effort <effort> [--home <directory>]');
const home = path.resolve(values.home || defaultHome());
const demo = path.join(home, 'demo');
if (!fs.existsSync(demo)) {
  fs.mkdirSync(demo, { recursive: true });
  fs.writeFileSync(path.join(demo, 'README.md'), '# Gemini Codex Handoff demo\n\nThis repository is reserved for bridge connection tests.\n');
  const git = (...args) => execFileSync('git', ['-C', demo, ...args], { windowsHide: true, stdio: 'pipe' });
  git('init'); git('config', 'user.name', 'Gemini Codex Handoff'); git('config', 'user.email', 'demo@example.invalid');
  git('add', 'README.md'); git('commit', '-m', 'Initialize connection demo');
}
addProject('demo', demo, home);
const bridge = await createBridge(home);
const server = await testServer(home, bridge);
let task;
let grant;
try {
  console.log('Testing OAuth and MCP on loopback; no public tunnel is running.');
  grant = await oauth(server); // locally approve only the test client created by this script
  const { tokens } = grant;
  const call = async (name, args = {}) => {
    const response = await rpc(server.base, tokens.access_token, 'tools/call', { name, arguments: args });
    const body = await response.json();
    if (body.error || body.result?.isError) throw new Error(body.error?.message || body.result.content[0].text);
    return JSON.parse(body.result.content[0].text);
  };
  const marker = 'GEMINI_CODEX_OK_' + crypto.randomBytes(6).toString('hex');
  task = await call('ask_codex', { request_id: crypto.randomUUID(), project: 'demo', mode: 'read-only', title: 'Gemini bridge local connection test',
    prompt: `Read README.md in the current project. Do not modify any file. Reply with the first heading and exactly this marker: ${marker}. Do not use external services or delegate work.`,
    model: values.model, effort: values.effort,
  });
  console.log(`Started ${task.task_id}: ${values.model} / ${values.effort}`);
  for (let attempt = 0; attempt < 9 && ['queued', 'running'].includes(task.status); attempt++) {
    task = await call('task_wait', { task_id: task.task_id, seconds: 20 });
    console.log(`Status: ${task.status}`);
  }
  if (task.status !== 'done' || !task.details.includes(marker) || !task.details.includes('Gemini Codex Handoff demo')) throw new Error(`Smoke test failed: ${task.details}`);
  console.log(`PASS: authenticated MCP → real Codex → returned project heading and unique marker.\nTask: ${task.task_id}\nModel: ${task.model}\nEffort: ${task.effort}\nDemo: ${readConfig(home).projects.demo}`);
  fs.writeFileSync(path.join(home, 'smoke-result.json'), JSON.stringify({ passed: true, time: new Date().toISOString(), task_id: task.task_id, model: task.model, effort: task.effort, demo: readConfig(home).projects.demo, desktopConnected: false }, null, 2));
} finally {
  if (task && ['queued', 'running'].includes(task.status)) await bridge.cancel({ task_id: task.task_id });
  // Revoke this test's grant only, leaving unrelated Gemini connections intact.
  if (grant) {
    await server.provider.revokeToken(grant.client, { token: grant.tokens.access_token });
    server.provider.db.prepare('DELETE FROM clients WHERE id=?').run(grant.client.client_id);
  }
  await server.close();
  bridge.close();
}
