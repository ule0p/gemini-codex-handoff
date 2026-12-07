import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { createApp } from '../src/server.js';

export const repository = fileURLToPath(new URL('../', import.meta.url));
export function temporary(prefix = 'test-') {
  const parent = path.join(repository, '.local', 'tests');
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, prefix));
}
export function cleanup(directory) {
  const parent = path.resolve(repository, '.local', 'tests') + path.sep;
  if (!path.resolve(directory).startsWith(parent)) throw new Error('Refusing test cleanup outside its temporary root.');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
export async function testServer(home, bridge = { projects: () => [], models: () => ({ models: [] }) }) {
  // Choose an ephemeral port, then configure the issuer before the first request.
  const { app, provider } = createApp({ home, publicUrl: 'http://127.0.0.1:1', bridge });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  // Re-create once the actual port is known so all OAuth metadata is exact.
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  provider.close();
  const base = `http://127.0.0.1:${port}`;
  const actual = createApp({ home, publicUrl: base, bridge });
  const running = actual.app.listen(port, '127.0.0.1');
  await once(running, 'listening');
  return { base, provider: actual.provider, async close() {
    running.closeAllConnections();
    await new Promise(resolve => running.close(resolve));
    actual.provider.close();
  } };
}

export async function oauth(server, { approve = true } = {}) {
  const { base, provider } = server;
  const redirect = 'http://127.0.0.1/callback';
  const registration = await fetch(base + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    client_name: 'Local test client', redirect_uris: [redirect], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  }) });
  if (registration.status !== 201) throw new Error(await registration.text());
  const client = await registration.json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const params = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'test-state', scope: 'codex', resource: base + '/mcp' });
  const authorization = await fetch(base + '/authorize?' + params);
  if (authorization.status !== 200) throw new Error(await authorization.text());
  const pending = provider.pending().find(p => p.client === client.client_id);
  if (!pending) throw new Error('No pending authorization.');
  const exchange = async (code, overrides = {}) => fetch(base + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: redirect, code, code_verifier: verifier, resource: base + '/mcp', ...overrides }) });
  if (!approve) return { client, pending, exchange };
  provider.approve(pending.id);
  const continued = await fetch(base + '/auth/continue/' + pending.id, { redirect: 'manual' });
  const target = new URL(continued.headers.get('location'));
  const code = target.searchParams.get('code');
  const tokenResponse = await exchange(code);
  if (tokenResponse.status !== 200) throw new Error(await tokenResponse.text());
  return { client, code, exchange, tokens: await tokenResponse.json(), state: target.searchParams.get('state') };
}

export async function rpc(base, token, method, params = {}) {
  return fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
}
