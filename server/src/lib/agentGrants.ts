// What assistants may use from outside (`JOTA_HOME/agents.json`, milestones
// 52-53): access tokens people made, sign-ins they approved, and the OAuth
// clients that registered themselves. Only hashes of secrets are stored, so
// the file can't be used to connect.

import crypto from 'node:crypto';
import path from 'node:path';

import { getServerHome } from './jotaHome.js';
import { readPrivateJson, writePrivateJson } from './privateFile.js';

export type AgentScope = 'read' | 'propose' | 'write';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
export const ACCESS_TOKEN_SECONDS = 3600;
/** A sign-in nobody used for this long is over. */
const IDLE_DAYS = 90;
/** A refresh token may be used again this soon: the answer may have been
 * lost, or two of the assistant's servers refreshed at once. */
const REUSE_GRACE_MS = 2 * MINUTE_MS;
/** Registering is open to anyone, so a client nobody approved goes soon.
 * An approved one is kept: ChatGPT registers once and keeps using it. */
const PENDING_CLIENT_MS = DAY_MS;
const APPROVED_CLIENT_MS = 365 * DAY_MS;
const MAX_PENDING_CLIENTS = 500;
const MAX_LIVE = 20;

export interface Grant {
  id: string;
  /** The one account it works for. */
  userId: string;
  kind: 'token' | 'oauth';
  name: string;
  scope: AgentScope;
  /** The workspace a call without `workspace` goes to. */
  workspaceId: string;
  /** May also use the account's other workspaces. */
  allWorkspaces: boolean;
  createdAt: number;
  lastUsedAt: number | null;
  /** `token`: the hash of the token itself. */
  tokenHash: string | null;
  /** `oauth`: who signed in, and the tokens it was given. */
  clientId: string | null;
  redirectHost: string | null;
  access: { hash: string; expiresAt: number }[];
  refresh: { hash: string; issuedAt: number; usedAt: number | null }[];
}

export interface RegisteredClient {
  id: string;
  name: string;
  redirectUris: string[];
  createdAt: number;
  approvedAt: number | null;
}

interface Store {
  grants: Grant[];
  clients: RegisteredClient[];
}

const storeFile = () => path.join(getServerHome(), 'agents.json');
export const hashSecret = (secret: string) => crypto.createHash('sha256').update(secret).digest('hex');
export const newSecret = (prefix: string) => `${prefix}${crypto.randomBytes(32).toString('base64url')}`;
const newId = (prefix: string) => `${prefix}${crypto.randomBytes(8).toString('hex')}`;

function read(now: number): Store {
  const raw = readPrivateJson<Partial<Store>>(storeFile());
  const grants = (raw?.grants ?? []).filter((g) => g.kind === 'token' || now - Math.max(g.createdAt, g.lastUsedAt ?? 0) < IDLE_DAYS * DAY_MS);
  const inUse = new Set(grants.map((g) => g.clientId));
  const clients = (raw?.clients ?? []).filter(
    (c) => inUse.has(c.id) || (c.approvedAt === null ? now - c.createdAt < PENDING_CLIENT_MS : now - c.approvedAt < APPROVED_CLIENT_MS),
  );
  return { grants, clients };
}
const write = (store: Store) => writePrivateJson(storeFile(), store);

// --- Grants ---

export function listGrants(userId: string, now = Date.now()): Grant[] {
  return read(now).grants.filter((g) => g.userId === userId);
}

export type NewGrant = Pick<Grant, 'userId' | 'name' | 'scope' | 'workspaceId' | 'allWorkspaces'>;

function addGrant(input: NewGrant, extra: Partial<Grant>, now: number): Grant {
  const grant: Grant = {
    ...input,
    id: newId('g_'),
    kind: 'token',
    createdAt: now,
    lastUsedAt: null,
    tokenHash: null,
    clientId: null,
    redirectHost: null,
    access: [],
    refresh: [],
    ...extra,
  };
  const store = read(now);
  store.grants.push(grant);
  write(store);
  return grant;
}

/** Returns the token too, which can't be shown again. */
export function createToken(input: NewGrant, now = Date.now()): { grant: Grant; token: string } {
  const token = newSecret('jota_');
  return { grant: addGrant(input, { tokenHash: hashSecret(token) }, now), token };
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  scope: AgentScope;
}

/** Gives the grant a new pair, forgetting its oldest. */
function issuePair(grant: Grant, now: number): TokenPair {
  const accessToken = newSecret('jota_at_');
  const refreshToken = newSecret('jota_rt_');
  grant.access = [...grant.access.filter((a) => a.expiresAt > now), { hash: hashSecret(accessToken), expiresAt: now + ACCESS_TOKEN_SECONDS * 1000 }].slice(-MAX_LIVE);
  grant.refresh = [...grant.refresh, { hash: hashSecret(refreshToken), issuedAt: now, usedAt: null }].slice(-MAX_LIVE);
  return { accessToken, refreshToken, scope: grant.scope };
}

export function createOAuthGrant(input: NewGrant, client: { clientId: string; redirectHost: string }, now = Date.now()): { grantId: string; tokens: TokenPair } {
  const draft = { access: [], refresh: [] } as unknown as Grant;
  draft.scope = input.scope;
  const tokens = issuePair(draft, now);
  const grant = addGrant(input, { kind: 'oauth', ...client, access: draft.access, refresh: draft.refresh }, now);
  return { grantId: grant.id, tokens };
}

/** New tokens for a refresh token, which then counts as used. Used again
 * later, someone else has a copy: the whole sign-in ends. */
export function refreshGrant(refreshToken: string, clientId: string, allowed: (userId: string) => boolean, onReuse: (grant: Grant) => void = () => {}, now = Date.now()): TokenPair | null {
  const store = read(now);
  const hash = hashSecret(refreshToken);
  const grant = store.grants.find((g) => g.clientId === clientId && g.refresh.some((r) => r.hash === hash));
  // An account that's off for now keeps its sign-ins for when it's back.
  if (!grant || !allowed(grant.userId)) return null;
  const entry = grant.refresh.find((r) => r.hash === hash)!;
  if (entry.usedAt !== null && now - entry.usedAt > REUSE_GRACE_MS) {
    write({ ...store, grants: store.grants.filter((g) => g !== grant) });
    onReuse(grant);
    return null;
  }
  entry.usedAt ??= now;
  grant.lastUsedAt = now;
  const tokens = issuePair(grant, now);
  write(store);
  return tokens;
}

/** The grant this token belongs to, or null. */
export function grantForToken(token: string, now = Date.now()): Grant | null {
  const store = read(now);
  const hash = hashSecret(token);
  const grant = store.grants.find((g) => (g.kind === 'token' ? g.tokenHash === hash : g.access.some((a) => a.hash === hash && a.expiresAt > now)));
  if (!grant) return null;
  if (now - (grant.lastUsedAt ?? 0) > 5 * MINUTE_MS) {
    grant.lastUsedAt = now;
    write(store);
  }
  return grant;
}

export function deleteGrants(matches: (grant: Grant) => boolean, now = Date.now()): number {
  const store = read(now);
  const grants = store.grants.filter((g) => !matches(g));
  const removed = store.grants.length - grants.length;
  if (removed > 0) write({ ...store, grants });
  return removed;
}

// --- OAuth clients that registered themselves ---

export function registerClient(name: string, redirectUris: string[], now = Date.now()): RegisteredClient {
  const store = read(now);
  const client: RegisteredClient = { id: newId('c_'), name, redirectUris, createdAt: now, approvedAt: null };
  const pending = store.clients.filter((c) => c.approvedAt === null).sort((a, b) => a.createdAt - b.createdAt);
  const drop = new Set(pending.slice(0, Math.max(0, pending.length + 1 - MAX_PENDING_CLIENTS)).map((c) => c.id));
  write({ ...store, clients: [...store.clients.filter((c) => !drop.has(c.id)), client] });
  return client;
}

export function findClient(id: string, now = Date.now()): RegisteredClient | null {
  return read(now).clients.find((c) => c.id === id) ?? null;
}

export function markClientApproved(id: string, now = Date.now()): void {
  const store = read(now);
  const client = store.clients.find((c) => c.id === id);
  if (!client) return;
  client.approvedAt = now;
  write(store);
}
