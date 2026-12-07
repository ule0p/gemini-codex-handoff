import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { InvalidClientMetadataError, InvalidGrantError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

const now = () => Math.floor(Date.now() / 1000);
const random = () => crypto.randomBytes(32).toString('base64url');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const escape = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class LocalAuth {
  constructor(home, resource) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    this.resource = resource;
    this.db = new DatabaseSync(path.join(home, 'auth.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL, approved INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, client TEXT NOT NULL, resource TEXT NOT NULL, access TEXT UNIQUE NOT NULL, refresh TEXT UNIQUE NOT NULL, access_expires INTEGER NOT NULL, refresh_expires INTEGER NOT NULL);
    `);
    this.clientsStore = {
      getClient: (id) => {
        const row = this.db.prepare('SELECT data FROM clients WHERE id=?').get(id);
        return row ? JSON.parse(row.data) : undefined;
      },
      registerClient: (info) => {
        if (!info.redirect_uris?.length || info.redirect_uris.some(uri => {
          const u = new URL(uri);
          return u.username || u.password || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)));
        })) throw new InvalidClientMetadataError('Use HTTPS redirect URLs (HTTP loopback is allowed for testing).');
        if (!['none', 'client_secret_post'].includes(info.token_endpoint_auth_method || 'client_secret_post')) throw new InvalidClientMetadataError('Supported client authentication: none, client_secret_post.');
        if (this.db.prepare('SELECT COUNT(*) AS n FROM clients').get().n >= 200) throw new InvalidClientMetadataError('Registration limit reached; remove unused clients locally.');
        this.db.prepare('INSERT INTO clients(id,data) VALUES(?,?)').run(info.client_id, JSON.stringify(info));
        return info;
      },
    };
  }

  close() { this.db.close(); }
  checkResource(resource) {
    if (resource && resource.href !== this.resource) throw new InvalidTargetError('Resource does not match this MCP server.');
  }
  checkScopes(scopes) {
    if (scopes?.some(s => s !== 'codex')) throw new InvalidScopeError('Only the codex scope is supported.');
  }
  cleanup() {
    const t = now();
    this.db.prepare('DELETE FROM requests WHERE expires<=?').run(t);
    this.db.prepare('DELETE FROM codes WHERE expires<=?').run(t);
    this.db.prepare('DELETE FROM grants WHERE refresh_expires<=?').run(t);
  }

  async authorize(client, params, res) {
    this.checkResource(params.resource);
    this.checkScopes(params.scopes);
    this.cleanup();
    const id = 'req_' + random(); // never begins with a CLI option prefix
    const data = { client: client.client_id, name: client.client_name || 'Unnamed OAuth client', redirect: params.redirectUri, challenge: params.codeChallenge, state: params.state, resource: this.resource };
    this.db.prepare('INSERT INTO requests(id,data,expires) VALUES(?,?,?)').run(id, JSON.stringify(data), now() + 600);
    this.page(res, id, data);
  }

  page(res, id, data, waiting = false) {
    res.set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'Referrer-Policy': 'no-referrer' });
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Connect Gemini Codex Handoff</title><meta name="viewport" content="width=device-width"><style>body{max-width:760px;margin:64px auto;padding:24px;font:17px/1.6 system-ui;color:#202124}code{overflow-wrap:anywhere;background:#eef1f5;padding:4px}a.continue{display:inline-block;padding:12px 24px;background:#eef1f5;color:#202124;border:1px solid #aaa;border-radius:6px;text-decoration:none}small{color:#555}</style><h1>Connect Gemini Codex Handoff</h1><p><strong>${escape(data.name)}</strong> requests access to the projects configured in your local bridge. It can ask local Codex to read code, edit isolated worktrees, and apply or discard changes.</p><p>Approve only a connection you just initiated in Gemini. Check the callback address in the local terminal:</p><p><code>${escape(data.redirect)}</code></p><p>On the computer running the bridge, run:</p><p><code>node bin/handoff.js auth approve ${escape(id)}</code></p><p><small>Use the same --home option if your server uses a custom data directory. Approval expires after 10 minutes. Request ID: ${escape(id)}</small></p>${waiting ? '<p>Still waiting for local approval.</p>' : ''}<a class="continue" href="/auth/continue/${escape(id)}">Continue after local approval / 已在本机批准，继续</a></html>`);
  }

  pending() {
    this.cleanup();
    return this.db.prepare('SELECT * FROM requests ORDER BY expires').all().map(row => {
      const d = JSON.parse(row.data);
      return { id: row.id, client: d.client, name: d.name, redirect: d.redirect, resource: d.resource, approved: Boolean(row.approved), expires: row.expires };
    });
  }

  approve(id) {
    const result = this.db.prepare('UPDATE requests SET approved=1 WHERE id=? AND expires>?').run(id, now());
    if (!result.changes) throw new Error('No live request with that ID. Start the Gemini connection again.');
  }

  continue(id, res) {
    const row = this.db.prepare('SELECT * FROM requests WHERE id=? AND expires>?').get(id, now());
    if (!row) return res.status(400).send('This connection request expired or was already used. Start again in Gemini.');
    const data = JSON.parse(row.data);
    if (!row.approved) return this.page(res, id, data, true);
    if (data.resource !== this.resource) return res.status(400).send('Server address changed. Start a new connection.');
    const code = random();
    this.db.prepare('INSERT INTO codes(hash,data,expires) VALUES(?,?,?)').run(hash(code), JSON.stringify(data), now() + 120);
    this.db.prepare('DELETE FROM requests WHERE id=?').run(id);
    const target = new URL(data.redirect);
    target.searchParams.set('code', code);
    if (data.state !== undefined) target.searchParams.set('state', data.state);
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').redirect(target.href);
  }

  code(client, code) {
    const row = this.db.prepare('SELECT data FROM codes WHERE hash=? AND expires>?').get(hash(code), now());
    const data = row && JSON.parse(row.data);
    if (!data || data.client !== client.client_id || data.resource !== this.resource) throw new InvalidGrantError('Invalid, expired or consumed authorization code.');
    return data;
  }
  async challengeForAuthorizationCode(client, code) { return this.code(client, code).challenge; }
  async exchangeAuthorizationCode(client, code, _verifier, redirectUri, resource) {
    this.checkResource(resource);
    const data = this.code(client, code);
    if (redirectUri !== data.redirect) throw new InvalidGrantError('Redirect URL mismatch.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.db.prepare('DELETE FROM codes WHERE hash=?').run(hash(code)).changes) throw new InvalidGrantError('Authorization code already consumed.');
      const tokens = this.issue(client.client_id);
      this.db.exec('COMMIT');
      return tokens;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  issue(client, id = random()) {
    const access = random(), refresh = random(), t = now();
    this.db.prepare('INSERT OR REPLACE INTO grants(id,client,resource,access,refresh,access_expires,refresh_expires) VALUES(?,?,?,?,?,?,?)')
      .run(id, client, this.resource, hash(access), hash(refresh), t + 3600, t + 30 * 86400);
    return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600, scope: 'codex' };
  }
  async exchangeRefreshToken(client, refresh, scopes, resource) {
    this.checkScopes(scopes);
    this.checkResource(resource);
    const row = this.db.prepare('SELECT * FROM grants WHERE refresh=? AND refresh_expires>?').get(hash(refresh), now());
    if (!row || row.client !== client.client_id || row.resource !== this.resource) throw new InvalidGrantError('Invalid refresh token.');
    return this.issue(client.client_id, row.id); // rotates both tokens; old ones stop working
  }
  async verifyAccessToken(token) {
    const row = this.db.prepare('SELECT * FROM grants WHERE access=? AND access_expires>?').get(hash(token), now());
    if (!row || row.resource !== this.resource) throw new InvalidTokenError('Invalid, expired or revoked access token.');
    return { token, clientId: row.client, scopes: ['codex'], expiresAt: row.access_expires, resource: new URL(row.resource) };
  }
  async revokeToken(client, { token }) {
    this.db.prepare('DELETE FROM grants WHERE client=? AND (access=? OR refresh=?)').run(client.client_id, hash(token), hash(token));
  }
  revokeAll() {
    this.db.exec('DELETE FROM grants; DELETE FROM codes; DELETE FROM requests; DELETE FROM clients;');
  }
}
