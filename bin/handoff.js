#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultHome, readConfig, writeConfig, addProject, publicOrigin } from '../src/config.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  home: { type: 'string' }, port: { type: 'string' }, 'public-url': { type: 'string' }, help: { type: 'boolean', short: 'h' },
} });
const home = path.resolve(values.home || defaultHome());
const [command, action, ...args] = positionals;

async function main() {
  if (values.help || !command) {
    console.log(`Gemini Codex Handoff — local Codex for the Gemini desktop app

node bin/handoff.js project add <name> <repository-root>
node bin/handoff.js project list
node bin/handoff.js project remove <name>
node bin/handoff.js serve [--port 43187] [--public-url https://your-domain]
node bin/handoff.js models
node bin/handoff.js tasks
node bin/handoff.js auth pending
node bin/handoff.js auth approve <request-id>
node bin/handoff.js auth revoke-all

Optional --home <directory> on every command, or GEMINI_CODEX_HOME.
Default data directory: ${home}
Only serve starts a listener. It always binds to 127.0.0.1.
Without --public-url, serve is loopback-only for local testing.`);
    return;
  }
  if (command === 'project') {
    if (action === 'add' && args.length === 2) console.log(JSON.stringify(addProject(args[0], args[1], home), null, 2));
    else if (action === 'list') console.log(JSON.stringify(readConfig(home).projects, null, 2));
    else if (action === 'remove' && args.length === 1) {
      const config = readConfig(home);
      delete config.projects[args[0]];
      writeConfig(config, home);
      console.log('Project removed. Its historical tasks are no longer exposed.');
    } else throw new Error('Usage: project add <name> <repository-root> | list | remove <name>');
    return;
  }
  if (command === 'auth') {
    const { LocalAuth } = await import('../src/auth.js');
    const auth = new LocalAuth(home);
    try {
      if (action === 'pending') console.log(JSON.stringify(auth.pending(), null, 2));
      else if (action === 'approve' && args.length === 1) {
        const pending = auth.pending().find(p => p.id === args[0]);
        if (!pending) throw new Error('Request not found or expired.');
        auth.approve(args[0]);
        console.log(`Approved ${pending.name} (${pending.redirect}). Return to the authorization page and click Continue.`);
      } else if (action === 'revoke-all') { auth.revokeAll(); console.log('All OAuth clients, pending requests and tokens revoked. Running Codex tasks are not cancelled.'); }
      else throw new Error('Usage: auth pending | approve <request-id> | revoke-all');
    } finally { auth.close(); }
    return;
  }
  const { createBridge } = await import('../src/bridge.js');
  const bridge = await createBridge(home);
  if (command === 'models' || command === 'tasks') {
    try { console.log(JSON.stringify(command === 'models' ? bridge.models() : bridge.list(), null, 2)); }
    finally { bridge.close(); }
    return;
  }
  if (command !== 'serve') { bridge.close(); throw new Error(`Unknown command: ${command}`); }
  const port = Number(values.port || readConfig(home).port || 43187);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port must be between 1 and 65535.');
  const origin = publicOrigin(values['public-url'] || `http://127.0.0.1:${port}`);
  const { createApp } = await import('../src/server.js');
  const { app, provider } = createApp({ home, publicUrl: origin, bridge });
  const listener = app.listen(port, '127.0.0.1', () => {
    console.log(`Gemini Codex Handoff listening on http://127.0.0.1:${port}\nMCP: ${origin}/mcp\nData: ${home}\nProjects: ${bridge.projects().map(p => p.name).join(', ') || '(none — register a project locally)'}\nOAuth and local approval required. No tunnel is started automatically.`);
  });
  listener.on('error', error => { console.error(error.message); provider.close(); bridge.close(); process.exitCode = 1; });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    listener.close(() => { provider.close(); bridge.close(); });
    listener.closeIdleConnections();
  });
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
