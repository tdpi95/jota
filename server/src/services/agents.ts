// Assistants connecting from outside (milestones 52-53, PLAN.md "Remote
// agent access"): access tokens a person makes in Settings, and the OAuth
// sign-in ChatGPT and Claude.ai use. Every token belongs to one account.

import crypto from 'node:crypto';
import type { Request } from 'express';

import {
  ACCESS_TOKEN_SECONDS,
  createOAuthGrant,
  createToken,
  deleteGrants,
  findClient,
  grantForToken,
  hashSecret,
  listGrants,
  markClientApproved,
  newSecret,
  refreshGrant,
  registerClient,
  type AgentScope,
  type Grant,
  type NewGrant,
  type TokenPair,
} from '../lib/agentGrants.js';
import { actor, logAccount } from '../lib/accountLog.js';
import { HttpError } from '../lib/httpError.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { isLoopbackHost } from '../lib/localRequestGuard.js';
import { guardedGet } from '../lib/netGuard.js';
import { allowedOrigins } from '../lib/serverConfig.js';
import { currentUser, findUser, isActiveUser } from '../lib/users.js';
import { mustChangePassword } from './auth.js';
import { listWorkspaces } from './workspaces.js';

const SCOPES: AgentScope[] = ['read', 'propose', 'write'];

function requireServerMode(): void {
  if (getJotaMode() !== 'server') throw new HttpError('only available in server mode', 404);
}

/** The address this request came to, one of jota's own (the guard ahead of
 * every route checked it). */
export function originOf(req: Request): string {
  const host = req.headers.host!.toLowerCase();
  return isLoopbackHost(host, req.socket.localPort) ? `http://${host}` : `https://${host.replace(/:443$/, '')}`;
}

// --- Settings: tokens and connected assistants ---

export interface AgentView {
  id: string;
  kind: Grant['kind'];
  name: string;
  scope: AgentScope;
  /** Null when it has been removed from jota: calls fail until reconnected. */
  workspace: string | null;
  allWorkspaces: boolean;
  redirectHost: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

function agentView(grant: Grant): AgentView {
  return {
    id: grant.id,
    kind: grant.kind,
    name: grant.name,
    scope: grant.scope,
    workspace: listWorkspaces().find((w) => w.id === grant.workspaceId)?.name ?? null,
    allWorkspaces: grant.allWorkspaces,
    redirectHost: grant.redirectHost,
    createdAt: new Date(grant.createdAt).toISOString(),
    lastUsedAt: grant.lastUsedAt === null ? null : new Date(grant.lastUsedAt).toISOString(),
  };
}

export function listAgents(req: Request): { url: string; agents: AgentView[] } {
  requireServerMode();
  // The public address: assistants on the internet can't use a second, local one.
  const origin = allowedOrigins()[0]?.origin ?? originOf(req);
  return { url: `${origin}/mcp`, agents: listGrants(currentUser().id).map(agentView).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
}

function parseName(value: unknown): string {
  // One line of plain text: it's shown on the consent page and in git.
  const name = typeof value === 'string' ? value.replace(/[\p{C}\s]+/gu, ' ').trim() : '';
  if (name === '' || name.length > 60) throw new HttpError('name must be 1 to 60 characters', 400);
  return name;
}

/** What a person chose for an assistant: always their own workspace. */
function parseAccess(body: Record<string, unknown>): Pick<NewGrant, 'scope' | 'workspaceId' | 'allWorkspaces'> {
  const { scope, workspaceId, allWorkspaces } = body;
  if (!SCOPES.includes(scope as AgentScope)) throw new HttpError('scope must be read, propose or write', 400);
  if (typeof allWorkspaces !== 'boolean') throw new HttpError('allWorkspaces must be true or false', 400);
  const workspace = listWorkspaces().find((w) => w.id === workspaceId);
  if (!workspace) throw new HttpError('unknown workspace', 404);
  return { scope: scope as AgentScope, workspaceId: workspace.id, allWorkspaces };
}

export function createAgentToken(body: Record<string, unknown>): { agent: AgentView; token: string } {
  requireServerMode();
  const userId = currentUser().id;
  if (listGrants(userId).length >= 100) throw new HttpError('too many connected assistants; revoke some first', 409);
  const { grant, token } = createToken({ userId, name: parseName(body.name), ...parseAccess(body) });
  logAccount(`${actor()} made an access token for "${grant.name}" (${grant.scope})`);
  return { agent: agentView(grant), token };
}

export function revokeAgent(id: string): void {
  requireServerMode();
  const userId = currentUser().id;
  const grant = listGrants(userId).find((g) => g.id === id);
  if (!grant) throw new HttpError('no such assistant', 404);
  deleteGrants((g) => g.id === id);
  logAccount(`${actor()} revoked "${grant.name}"`);
}

// --- Checking a call ---

const canConnect = (userId: string) => {
  const user = findUser(userId);
  return user !== null && isActiveUser(user) && !mustChangePassword(user);
};

/** The grant behind `Authorization: Bearer …`, if its account may use jota. */
export function authenticateAgent(req: Request): Grant | null {
  const token = /^Bearer ([\w-]{20,200})$/i.exec(req.get('authorization') ?? '')?.[1];
  const grant = token ? grantForToken(token) : null;
  return grant && canConnect(grant.userId) ? grant : null;
}

// --- OAuth: who is asking ---

/** An answer for the assistant, in OAuth's own error form. */
export class OAuthError extends HttpError {
  constructor(
    readonly oauthCode: string,
    message: string,
    statusCode = 400,
  ) {
    super(message, statusCode, 'oauth');
    this.name = 'OAuthError';
  }
}

export function serverMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

export function resourceMetadata(origin: string) {
  return { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: 'jota' };
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** HTTPS anywhere, or plain HTTP to an app on the person's own machine. */
function parseRedirectUri(value: unknown): URL {
  if (typeof value === 'string' && value.length <= 2000) {
    try {
      const url = new URL(value);
      const safe = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
      if (safe && !value.includes('#') && !url.username && !url.password) return url;
    } catch {
      /* below */
    }
  }
  throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https:// addresses, or http:// on localhost');
}

/** Exactly as registered, except the port on localhost, which an app picks
 * anew each time (RFC 8252 7.3). */
function matchesRegistered(asked: string, registered: string): boolean {
  if (asked === registered) return true;
  const a = new URL(asked);
  const b = new URL(registered);
  return a.protocol === 'http:' && b.protocol === 'http:' && LOOPBACK.has(a.hostname) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}

interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  /** Set when `id` is an address that was checked: who published it. */
  verifiedHost: string | null;
}

function parseClientFields(body: Record<string, unknown>): { name: string; redirectUris: string[] } {
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 20) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must list 1 to 20 addresses');
  uris.forEach(parseRedirectUri);
  let name = '';
  if (typeof body.client_name === 'string') name = body.client_name.replace(/[\p{C}\s]+/gu, ' ').trim().slice(0, 60);
  return { name: name || new URL(uris[0]).hostname, redirectUris: uris };
}

export function registerOAuthClient(body: unknown) {
  const { name, redirectUris } = parseClientFields((body ?? {}) as Record<string, unknown>);
  const client = registerClient(name, redirectUris);
  return {
    client_id: client.id,
    client_id_issued_at: Math.floor(client.createdAt / 1000),
    client_name: client.name,
    redirect_uris: client.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

const DOCUMENT_LIMIT = 64 * 1024;
const DOCUMENT_TTL_MS = 60 * 60_000;
const documents = new Map<string, { client: OAuthClient; until: number }>();

/** A Client ID Metadata Document: the client's id is the address of a file
 * describing it. Only fetched for someone who is signed in. */
async function fetchClient(id: string): Promise<OAuthClient> {
  const cached = documents.get(id);
  if (cached && cached.until > Date.now()) return cached.client;
  let url: URL;
  try {
    url = new URL(id);
  } catch {
    throw new OAuthError('invalid_client', 'unknown client');
  }
  if (url.protocol !== 'https:' || url.pathname === '/' || url.hash || id.includes('#') || url.username || url.password || id.length > 1000) {
    throw new OAuthError('invalid_client', 'unknown client');
  }
  let text = '';
  try {
    const response = await guardedGet(id, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' }, maxRedirects: 0 });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error(`HTTP ${response.statusCode}`);
    }
    response.setEncoding('utf8');
    for await (const chunk of response) {
      text += chunk;
      if (text.length > DOCUMENT_LIMIT) throw new Error('too large');
    }
  } catch (err) {
    throw new OAuthError('invalid_client', `could not read the assistant's details from ${url.hostname}: ${(err as Error).message}`);
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new OAuthError('invalid_client', `${url.hostname} did not return valid details for this assistant`);
  }
  if (raw?.client_id !== id) throw new OAuthError('invalid_client', `the details at ${url.hostname} are for another assistant`);
  // jota only knows public clients (PKCE, no secret). One that insists on
  // proving itself some other way must not be taken at its word.
  const methods = Array.isArray(raw.token_endpoint_auth_methods_supported) ? raw.token_endpoint_auth_methods_supported : [raw.token_endpoint_auth_method ?? 'none'];
  if (!methods.includes('none')) throw new OAuthError('invalid_client', 'this assistant needs a kind of sign-in jota does not support');
  const client: OAuthClient = { id, ...parseClientFields(raw), verifiedHost: url.hostname };
  if (documents.size >= 200) documents.clear();
  documents.set(id, { client, until: Date.now() + DOCUMENT_TTL_MS });
  return client;
}

/** Test-only. */
export function rememberClientDocument(client: OAuthClient): void {
  documents.set(client.id, { client, until: Date.now() + DOCUMENT_TTL_MS });
}

async function resolveClient(id: unknown): Promise<OAuthClient> {
  if (typeof id !== 'string' || id === '') throw new OAuthError('invalid_client', 'unknown client');
  if (id.startsWith('https://')) return fetchClient(id);
  const client = findClient(id);
  if (!client) throw new OAuthError('invalid_client', 'unknown client; remove jota from the assistant and add it again');
  return { id: client.id, name: client.name, redirectUris: client.redirectUris, verifiedHost: null };
}

/** `resource` names the server the token is for. Any of jota's own
 * addresses is this same server; anything else is someone else's. */
function checkResource(resource: unknown, origin: string): void {
  if (resource === undefined || resource === '') return;
  const known = [origin, ...allowedOrigins().map((u) => u.origin)].flatMap((o) => [o, `${o}/mcp`]);
  if (typeof resource !== 'string' || !URL.canParse(resource) || !known.includes(new URL(resource).href.replace(/\/$/, ''))) {
    throw new OAuthError('invalid_target', 'resource is not this jota');
  }
}

// --- OAuth: the consent page ---

export type AuthorizeParams = Record<string, unknown>;

interface CheckedRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string | null;
  /** Set when the request can't be granted; the assistant is told why. */
  problem: OAuthError | null;
  challenge: string;
  /** The most it asked for; nothing beyond that is offered. */
  maxScope: AgentScope;
}

async function checkRequest(params: AuthorizeParams, origin: string): Promise<CheckedRequest> {
  const client = await resolveClient(params.client_id);
  const redirectUri = params.redirect_uri === undefined && client.redirectUris.length === 1 ? client.redirectUris[0] : params.redirect_uri;
  parseRedirectUri(redirectUri);
  // Until this holds, nobody is sent anywhere.
  if (!client.redirectUris.some((r) => matchesRegistered(redirectUri as string, r))) {
    throw new OAuthError('invalid_request', 'the address to return to is not one this assistant registered');
  }
  let problem: OAuthError | null = null;
  const challenge = params.code_challenge;
  if (params.response_type !== 'code') problem = new OAuthError('unsupported_response_type', 'response_type must be code');
  else if (typeof challenge !== 'string' || !/^[\w-]{43}$/.test(challenge) || params.code_challenge_method !== 'S256') {
    problem = new OAuthError('invalid_request', 'PKCE with S256 is required');
  } else {
    try {
      checkResource(params.resource, origin);
    } catch (err) {
      problem = err as OAuthError;
    }
  }
  const asked = typeof params.scope === 'string' ? params.scope.split(' ') : [];
  return {
    client,
    redirectUri: redirectUri as string,
    state: typeof params.state === 'string' ? params.state : null,
    problem,
    challenge: challenge as string,
    maxScope: [...SCOPES].reverse().find((s) => asked.includes(s)) ?? 'write',
  };
}

/** Back to the assistant. `iss` says which server answered (RFC 9207). */
function redirectBack(request: CheckedRequest, origin: string, answer: Record<string, string>): string {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value);
  if (request.state !== null) url.searchParams.set('state', request.state);
  url.searchParams.set('iss', origin);
  return url.href;
}

export interface ConsentView {
  name: string;
  /** Who published the assistant's details; null: only its own word. */
  verifiedHost: string | null;
  redirectHost: string;
  /** It returns to an app on the person's own computer. */
  local: boolean;
  maxScope: AgentScope;
  problem: string | null;
  /** Where "Cancel" goes. */
  cancelUrl: string;
}

export async function describeAuthorization(req: Request, params: AuthorizeParams): Promise<ConsentView> {
  requireServerMode();
  const origin = originOf(req);
  const request = await checkRequest(params, origin);
  const redirect = new URL(request.redirectUri);
  const failure: Record<string, string> = request.problem ? { error: request.problem.oauthCode, error_description: request.problem.message } : { error: 'access_denied' };
  return {
    name: request.client.name,
    verifiedHost: request.client.verifiedHost,
    redirectHost: redirect.host,
    local: LOOPBACK.has(redirect.hostname),
    maxScope: request.maxScope,
    problem: request.problem?.message ?? null,
    cancelUrl: redirectBack(request, origin, failure),
  };
}

const CODE_MS = 2 * 60_000;
interface PendingCode {
  grant: NewGrant;
  clientId: string;
  redirectUri: string;
  challenge: string;
  expiresAt: number;
  /** Set once exchanged. Seeing the code again means it leaked. */
  grantId: string | null;
}
const codes = new Map<string, PendingCode>();

export async function approveAuthorization(req: Request, params: AuthorizeParams, choice: Record<string, unknown>): Promise<{ redirectTo: string }> {
  requireServerMode();
  const userId = currentUser().id;
  const origin = originOf(req);
  const request = await checkRequest(params, origin);
  if (request.problem) throw request.problem;
  const access = parseAccess(choice);
  if (SCOPES.indexOf(access.scope) > SCOPES.indexOf(request.maxScope)) throw new HttpError('the assistant did not ask for that much', 400);
  if (listGrants(userId).length >= 100) throw new HttpError('too many connected assistants; revoke some first', 409);
  const now = Date.now();
  for (const [key, entry] of codes) if (entry.expiresAt <= now) codes.delete(key);
  const code = newSecret('');
  codes.set(hashSecret(code), {
    grant: { userId, name: request.client.name, ...access },
    clientId: request.client.id,
    redirectUri: request.redirectUri,
    challenge: request.challenge,
    expiresAt: now + CODE_MS,
    grantId: null,
  });
  markClientApproved(request.client.id);
  logAccount(`${actor()} let "${request.client.name}" connect (${access.scope}), returning to ${new URL(request.redirectUri).host}`);
  return { redirectTo: redirectBack(request, origin, { code }) };
}

// --- OAuth: the token endpoint ---

const tokenReply = (tokens: TokenPair) => ({
  access_token: tokens.accessToken,
  token_type: 'Bearer',
  expires_in: ACCESS_TOKEN_SECONDS,
  refresh_token: tokens.refreshToken,
  scope: tokens.scope,
});

export function exchangeToken(req: Request, body: Record<string, unknown>) {
  const { grant_type: type, client_id: clientId } = body;
  if (typeof clientId !== 'string') throw new OAuthError('invalid_client', 'client_id is missing', 401);
  if (type === 'authorization_code') {
    checkResource(body.resource, originOf(req));
    const entry = typeof body.code === 'string' ? codes.get(hashSecret(body.code)) : undefined;
    const invalid = new OAuthError('invalid_grant', 'the code is wrong, expired or already used');
    if (!entry || entry.clientId !== clientId || entry.expiresAt <= Date.now()) throw invalid;
    if (entry.grantId !== null) {
      deleteGrants((g) => g.id === entry.grantId);
      logAccount(`"${entry.grant.name}" disconnected: its sign-in code was used twice`, req.ip);
      throw invalid;
    }
    const verifier = body.code_verifier;
    const proves =
      typeof verifier === 'string' && /^[\w.~-]{43,128}$/.test(verifier) && crypto.createHash('sha256').update(verifier).digest('base64url') === entry.challenge;
    if (!proves || (body.redirect_uri !== undefined && body.redirect_uri !== entry.redirectUri) || !canConnect(entry.grant.userId)) throw invalid;
    const { grantId, tokens } = createOAuthGrant(entry.grant, { clientId, redirectHost: new URL(entry.redirectUri).host });
    entry.grantId = grantId;
    return tokenReply(tokens);
  }
  if (type === 'refresh_token') {
    checkResource(body.resource, originOf(req));
    const reused = (g: Grant) => logAccount(`${findUser(g.userId)?.username}: "${g.name}" disconnected, an old token was used again`, req.ip);
    const refreshed = typeof body.refresh_token === 'string' ? refreshGrant(body.refresh_token, clientId, canConnect, reused) : null;
    if (!refreshed) throw new OAuthError('invalid_grant', 'sign in to jota again');
    return tokenReply(refreshed);
  }
  throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

/** RFC 7009: the same answer whether or not the token existed. */
export function revokeToken(body: Record<string, unknown>): void {
  if (typeof body.token !== 'string' || typeof body.client_id !== 'string') return;
  const hash = hashSecret(body.token);
  deleteGrants((g) => g.clientId === body.client_id && [...g.access, ...g.refresh].some((t) => t.hash === hash));
}
