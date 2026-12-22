// Who a piece of work is for (milestone 50, PLAN.md "User context").
//
// Every request, MCP call and background job runs inside a context naming
// the user, the workspace it asked for, and the assistant making the change.
// It travels through async code by itself (AsyncLocalStorage), so services
// keep their signatures: `getJotaHome()` reads the user from here, and
// `getActiveWorkspace()` the workspace.
//
// In local mode there are no users, and running outside a context is fine.
// In server mode `getJotaHome()` throws outside one: work that lost track of
// its user must fail, never fall back to somebody's data.

import { AsyncLocalStorage } from 'node:async_hooks';

export interface JotaContext {
  /** Server mode: the account. Null in local mode. */
  userId: string | null;
  /** The workspace this window asked for; null means the last opened one. */
  workspaceId: string | null;
  /** The MCP client making the change, for the commit trailer. */
  commitClient: string | null;
}

const EMPTY: JotaContext = { userId: null, workspaceId: null, commitClient: null };
const storage = new AsyncLocalStorage<JotaContext>();

/** Account ids name a folder, so nothing else may pass for one. */
const USER_ID_RE = /^u_[a-z0-9]{8,32}$/;
export function isUserId(value: unknown): value is string {
  return typeof value === 'string' && USER_ID_RE.test(value);
}

export function currentContext(): Readonly<JotaContext> {
  return storage.getStore() ?? EMPTY;
}

/** Runs `fn` as this user (null: local mode's only one), starting from a
 * clean context: nothing of the caller's workspace or assistant carries
 * over. That matters for a loop started from a request, which outlives it. */
export function runAsUser<T>(userId: string | null, fn: () => T, workspaceId: string | null = null): T {
  if (userId !== null && !isUserId(userId)) throw new Error('invalid user id');
  return storage.run({ ...EMPTY, userId, workspaceId }, fn);
}

/** Same user, but working in this workspace. */
export function runInWorkspace<T>(workspaceId: string, fn: () => T): T {
  return storage.run({ ...currentContext(), workspaceId }, fn);
}

/** Same user, with commits naming this assistant. */
export function runWithCommitClient<T>(client: string | null, fn: () => T): T {
  return storage.run({ ...currentContext(), commitClient: client?.trim() || null }, fn);
}

/** A key for state kept per user in memory. `homeDir` is the tests' scratch
 * home, which stands for a user of its own. */
export function userKey(homeDir?: string): string {
  return homeDir !== undefined ? `home:${homeDir}` : (currentContext().userId ?? 'local');
}
