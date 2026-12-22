// What assistants call directly (milestones 52-53, server mode only): the
// MCP endpoint and the OAuth endpoints that go with it. Mounted ahead of the
// browser guard. That one wants jota's own Origin because a browser sends
// its cookie by itself; nothing here reads a cookie, only a token the caller
// must already have.

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import express, { Router, type ErrorRequestHandler, type Request, type RequestHandler } from 'express';

import type { Grant } from '../lib/agentGrants.js';
import { runAsUser } from '../lib/context.js';
import { HttpError } from '../lib/httpError.js';
import { isLoopbackHost } from '../lib/localRequestGuard.js';
import { countAttempt } from '../lib/rateLimit.js';
import { isAllowedPublicHost } from '../lib/serverRequestGuard.js';
import { MCP_INSTRUCTIONS, registerTools } from '../mcp/tools.js';
import * as agents from '../services/agents.js';
import { touchWorkspace } from '../services/workspaces.js';

const ownHostOnly: RequestHandler = (req, res, next) => {
  const { host } = req.headers;
  if (!isAllowedPublicHost(host) && !isLoopbackHost(host, req.socket.localPort)) {
    res.status(403).json({ error: 'forbidden: this is not an address jota is set up for' });
    return;
  }
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  next();
};

const limit = (name: string, max: number): RequestHandler => (req, res, next) => {
  const wait = countAttempt({ [`${name}:${req.ip ?? ''}`]: max });
  if (wait === null) return next();
  res.set('Retry-After', String(wait));
  res.status(429).json({ error: 'temporarily_unavailable', error_description: 'too many requests; try again later' });
};

const oauthErrors: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = err instanceof HttpError ? err.statusCode : ((err as { status?: number }).status ?? 500);
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: err instanceof agents.OAuthError ? err.oauthCode : status >= 500 ? 'server_error' : 'invalid_request',
    error_description: status >= 500 ? 'internal error' : (err as Error).message,
  });
};

// --- /mcp ---

const agentOf = new WeakMap<Request, Grant>();

/** Before the body is read, so nobody without a token can send a big one. */
const requireAgent: RequestHandler = (req, res, next) => {
  const grant = agents.authenticateAgent(req);
  if (!grant) {
    // Where to sign in: this is what starts ChatGPT's and Claude's flow.
    const problem = req.headers.authorization ? 'error="invalid_token", error_description="sign in to jota again", ' : '';
    res.set('WWW-Authenticate', `Bearer ${problem}resource_metadata="${agents.originOf(req)}/.well-known/oauth-protected-resource/mcp", scope="write"`);
    res.status(401).json({ error: 'invalid_token', error_description: 'a valid access token is needed' });
    return;
  }
  agentOf.set(req, grant);
  next();
};

/** One server per request and no session, so a restart strands nobody and
 * there's no session id that could be used with another token. */
const handleMcp: RequestHandler = (req, res, next) => {
  const grant = agentOf.get(req)!;
  const asOwner = <T>(fn: () => T): T => runAsUser(grant.userId, fn);
  const server = new McpServer({ name: 'jota', version: '0.1.0' }, { instructions: MCP_INSTRUCTIONS });
  asOwner(() => {
    touchWorkspace(grant.workspaceId); // auto sync picks up what it writes
    registerTools(server, { path: '', id: grant.workspaceId }, {
      scope: grant.scope,
      remote: { clientName: grant.name, onlyDefaultWorkspace: !grant.allWorkspaces, run: asOwner },
    });
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => void server.close());
  server
    .connect(transport)
    .then(() => transport.handleRequest(req, res, req.body))
    .catch(next);
};

const router = Router();
router.use(['/mcp', '/.well-known', '/oauth/token', '/oauth/register', '/oauth/revoke'], ownHostOnly);

router.post('/mcp', requireAgent, express.json({ limit: '4mb' }), handleMcp);
// Nothing is ever pushed to the client, so there's no stream to open.
router.all('/mcp', requireAgent, (_req, res) => {
  res.set('Allow', 'POST').status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
});

router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
  res.json(agents.resourceMetadata(agents.originOf(req)));
});
router.get('/.well-known/oauth-authorization-server', (req, res) => {
  res.json(agents.serverMetadata(agents.originOf(req)));
});
// Not the app's page, which other addresses fall back to.
router.use('/.well-known', (_req, res) => {
  res.status(404).json({ error: 'not found' });
});

router.post('/oauth/register', limit('register', 20), express.json({ limit: '32kb' }), (req, res) => {
  res.status(201).json(agents.registerOAuthClient(req.body));
});
router.post('/oauth/token', limit('token', 300), express.urlencoded({ extended: false, limit: '32kb' }), (req, res) => {
  res.json(agents.exchangeToken(req, req.body ?? {}));
});
router.post('/oauth/revoke', limit('token', 300), express.urlencoded({ extended: false, limit: '32kb' }), (req, res) => {
  agents.revokeToken(req.body ?? {});
  res.status(200).end();
});
router.use(['/mcp', '/oauth/token', '/oauth/register', '/oauth/revoke'], oauthErrors);

export default router;
