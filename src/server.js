import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { publicOrigin } from './config.js';
import { LocalAuth } from './auth.js';
import { makeMcp } from './mcp.js';

export function createApp({ home, publicUrl, bridge }) {
  const origin = publicOrigin(publicUrl);
  const resource = new URL('/mcp', origin);
  const provider = new LocalAuth(home, resource.href);
  const app = createMcpExpressApp({ host: '127.0.0.1', allowedHosts: ['127.0.0.1', 'localhost', new URL(origin).hostname] });
  app.disable('x-powered-by');
  // Only a proxy on this machine is trusted; never trust arbitrary proxy chains.
  app.set('trust proxy', 'loopback');
  // Operational diagnostics never include query strings, tokens, client secrets or prompts.
  app.use((req, res, next) => {
    const requestPath = req.path;
    let oauthError;
    const json = res.json;
    res.json = function (body) {
      if (typeof body?.error === 'string' && /^[a-z_]+$/.test(body.error)) oauthError = body.error;
      return json.call(this, body);
    };
    res.once('finish', () => {
      if (!['/mcp', '/token', '/register', '/authorize'].includes(requestPath)) return;
      console.log(JSON.stringify({ time: new Date().toISOString(), method: req.method, path: requestPath, status: res.statusCode,
        ...(requestPath === '/token' ? { oauthError, grant: req.body?.grant_type, redirectSupplied: Boolean(req.body?.redirect_uri), resourceSupplied: Boolean(req.body?.resource), clientAuth: req.headers.authorization?.split(' ')[0] || 'body' } : {}),
        ...(requestPath === '/mcp' ? { rpc: req.body?.method, tool: req.body?.method === 'tools/call' ? req.body?.params?.name : undefined } : {}),
      }));
    });
    next();
  });
  app.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(mcpAuthRouter({ provider, issuerUrl: new URL(origin), resourceServerUrl: resource, scopesSupported: ['codex'], resourceName: 'Gemini Codex Handoff' }));
  app.get('/auth/continue/:id', (req, res) => provider.continue(req.params.id, res));
  app.get('/health', (_req, res) => res.json({ name: 'gemini-codex-handoff', version: '0.1.0', status: 'ok', authentication: 'required' }));
  app.get('/', (_req, res) => res.type('text').send('Gemini Codex Handoff. MCP endpoint: /mcp. OAuth authorization and local approval are required.'));
  app.use('/mcp', requireBearerAuth({ verifier: provider, requiredScopes: ['codex'], expectedResource: resource, resourceMetadataUrl: new URL('/.well-known/oauth-protected-resource/mcp', origin).href }));
  app.post('/mcp', async (req, res) => {
    const mcp = makeMcp(bridge);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void mcp.close(); });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'MCP request failed.' } });
    }
  });
  app.all('/mcp', (_req, res) => res.set('Allow', 'POST').status(405).send('Use stateless Streamable HTTP POST.'));
  app.use((_error, _req, res, _next) => { if (!res.headersSent) res.status(400).send('Invalid request.'); });
  return { app, provider };
}
