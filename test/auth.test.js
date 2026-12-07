import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { temporary, cleanup, testServer, oauth, rpc } from './helpers.js';
import { LocalAuth } from '../src/auth.js';

test('remote OAuth requires local approval, rejects bad PKCE and one-time code replay', async () => {
  const home = temporary('auth-');
  const s = await testServer(home);
  try {
    const unauth = await rpc(s.base, null, 'tools/list');
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate'), /oauth-protected-resource\/mcp/);
    const metadata = await (await fetch(s.base + '/.well-known/oauth-authorization-server')).json();
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    const protectedMetadata = await (await fetch(s.base + '/.well-known/oauth-protected-resource/mcp')).json();
    assert.equal(protectedMetadata.resource, s.base + '/mcp');
    const denied = await new Promise((resolve, reject) => {
      const req = http.get(s.base + '/health', { headers: { host: 'untrusted.example' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
    });
    assert.equal(denied, 403);

    const flow = await oauth(s, { approve: false });
    const waiting = await fetch(s.base + '/auth/continue/' + flow.pending.id, { redirect: 'manual' });
    assert.equal(waiting.status, 200);
    assert.match(await waiting.text(), /Still waiting/);
    assert.equal(s.provider.db.prepare('SELECT COUNT(*) AS n FROM grants').get().n, 0);
    // Approval works through a separate local process/connection to the database.
    const local = new LocalAuth(home);
    local.approve(flow.pending.id);
    local.close();
    const redirect = await fetch(s.base + '/auth/continue/' + flow.pending.id, { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    const code = new URL(redirect.headers.get('location')).searchParams.get('code');
    const wrongPkce = await flow.exchange(code, { code_verifier: 'x'.repeat(43) });
    assert.equal(wrongPkce.status, 400);
    const wrongResource = await flow.exchange(code, { resource: 'https://other.example/mcp' });
    assert.equal(wrongResource.status, 400);
    const wrongRedirect = await flow.exchange(code, { redirect_uri: 'http://127.0.0.1/wrong' });
    assert.equal(wrongRedirect.status, 400);
    const response = await flow.exchange(code);
    assert.equal(response.status, 200);
    const tokens = await response.json();
    assert.equal((await flow.exchange(code)).status, 400);
    assert.equal((await rpc(s.base, tokens.access_token, 'tools/list')).status, 200);
    const init = await (await rpc(s.base, tokens.access_token, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).json();
    assert.match(init.result.instructions, /EVERY NEW TASK/);
    const tools = await (await rpc(s.base, tokens.access_token, 'tools/list')).json();
    assert.equal(tools.result.tools.length, 10);
    assert.equal(tools.result.tools.find(t => t.name === 'task_apply').annotations.destructiveHint, true);
    const invalid = await (await rpc(s.base, tokens.access_token, 'tools/call', { name: 'ask_codex', arguments: { project: 'demo', prompt: 'hello', request_id: 'missing-selection' } })).json();
    assert.ok(invalid.result?.isError || invalid.error);
    const row = s.provider.db.prepare('SELECT * FROM grants').get();
    assert.notEqual(row.access, tokens.access_token);
    assert.notEqual(row.refresh, tokens.refresh_token);
    s.provider.db.prepare('UPDATE grants SET access_expires=0').run();
    assert.equal((await rpc(s.base, tokens.access_token, 'tools/list')).status, 401);
  } finally { await s.close(); cleanup(home); }
});

test('refresh rotates credentials, client boundaries hold and local revoke removes access', async () => {
  const home = temporary('refresh-');
  const s = await testServer(home);
  try {
    const a = await oauth(s), b = await oauth(s);
    assert.equal(a.state, 'test-state');
    const refresh = (client, token) => fetch(s.base + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', client_id: client, refresh_token: token, resource: s.base + '/mcp' }) });
    assert.equal((await refresh(b.client.client_id, a.tokens.refresh_token)).status, 400);
    const rotated = await refresh(a.client.client_id, a.tokens.refresh_token);
    assert.equal(rotated.status, 200);
    const next = await rotated.json();
    assert.equal((await rpc(s.base, a.tokens.access_token, 'tools/list')).status, 401);
    assert.equal((await refresh(a.client.client_id, a.tokens.refresh_token)).status, 400);
    assert.equal((await rpc(s.base, next.access_token, 'tools/list')).status, 200);
    const wrongIssuer = new LocalAuth(home, 'https://different.example/mcp');
    await assert.rejects(wrongIssuer.verifyAccessToken(next.access_token), /Invalid/);
    wrongIssuer.close();
    s.provider.revokeAll();
    assert.equal((await rpc(s.base, next.access_token, 'tools/list')).status, 401);
    assert.equal((await rpc(s.base, b.tokens.access_token, 'tools/list')).status, 401);
  } finally { await s.close(); cleanup(home); }
});

test('registration refuses non-HTTPS off-device redirect URIs', async () => {
  const home = temporary('redirect-');
  const s = await testServer(home);
  try {
    for (const uri of ['http://external.example/callback', 'https://user:password@example.com/callback', 'https://example.com/callback#fragment', 'javascript:alert(1)']) {
      const r = await fetch(s.base + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [uri], token_endpoint_auth_method: 'none' }) });
      assert.equal(r.status, 400, uri);
    }
  } finally { await s.close(); cleanup(home); }
});
