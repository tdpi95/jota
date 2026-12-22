// Remote sync service (PLAN.md "Remote & cloud sync" #1, milestone 6) — the
// one implementation `routes/sync.ts` and (later) any MCP tool call into.
// Bridges the workspace registry's `sync` field (persisted remote URL +
// last-synced timestamp) with the `SyncProvider` in lib/sync/gitRemote.ts.


import { assertWithinQuota } from '../lib/diskUsage.js';
import { ensureGitKey, normalizeRemoteUrl, remoteGitEnv } from '../lib/gitEnv.js';
import { HttpError } from '../lib/httpError.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import * as gitRemote from '../lib/sync/gitRemote.js';
import type { PullResult, SyncStatus } from '../lib/sync/types.js';
import { readRegistry, writeRegistry, type WorkspaceSyncConfig } from '../lib/workspaces.js';
import { getActiveWorkspaceOrThrow, recheckLinks } from './workspaces.js';

export class SyncServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'SyncServiceError';
  }
}

function lastSyncedAtOf(sync: WorkspaceSyncConfig | undefined): string | null {
  return sync?.provider === 'git-remote' ? sync.lastSyncedAt : null;
}

/** Persists a new `lastSyncedAt` for the active workspace's sync config after
 * a successful push/pull. Best-effort against a concurrent registry write is
 * not a concern here — the registry is single-writer (this process). */
function touchLastSyncedAt(workspaceId: string, homeDir?: string): void {
  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === workspaceId);
  if (entry?.sync?.provider === 'git-remote') {
    entry.sync = { ...entry.sync, lastSyncedAt: new Date().toISOString() };
    writeRegistry(registry, homeDir);
  }
}

export function getRemote(homeDir?: string): WorkspaceSyncConfig {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  return workspace.sync ?? { provider: 'none' };
}

/** `PUT /api/vault/git/remote` — sets (or updates) the workspace's `origin`
 * remote and records it in the registry. */
export function setRemote(url: string, homeDir?: string): WorkspaceSyncConfig {
  if (!url || url.trim() === '') throw new SyncServiceError('url is required', 400);
  const workspace = getActiveWorkspaceOrThrow(homeDir);

  let remoteUrl = url.trim();
  if (getJotaMode() === 'server') {
    remoteUrl = normalizeRemoteUrl(remoteUrl);
    remoteGitEnv(remoteUrl); // refuses a private address now rather than at the first sync
  }
  gitRemote.setRemote(workspace.path, remoteUrl);

  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === workspace.id);
  if (!entry) throw new SyncServiceError(`no workspace with id ${workspace.id}`, 404);
  const sync: WorkspaceSyncConfig = { provider: 'git-remote', remoteUrl, lastSyncedAt: lastSyncedAtOf(entry.sync) };
  entry.sync = sync;
  writeRegistry(registry, homeDir);
  return sync;
}

function requireRemote(homeDir?: string): { path: string; id: string } {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  if (!gitRemote.getRemote(workspace.path)) {
    throw new SyncServiceError('no remote configured for this workspace — set one first', 400);
  }
  return workspace;
}

/** `POST /api/vault/git/push`. */
export function push(homeDir?: string, opts: gitRemote.GitRunOptions = {}): void {
  const workspace = requireRemote(homeDir);
  try {
    gitRemote.push(workspace.path, opts);
  } catch (err) {
    throw new SyncServiceError(`push failed: ${(err as Error).message}`, 502);
  }
  touchLastSyncedAt(workspace.id, homeDir);
}

/**
 * `POST /api/vault/git/pull`. A conflict is returned as data (PullResult),
 * not thrown — it's an expected outcome for the caller to surface to the
 * user, not a service failure. On a clean pull, re-reconciles the index for
 * whatever changed (PLAN.md "Recovery surface" applies the same pattern to
 * revert).
 */
export function pull(homeDir?: string, opts: gitRemote.GitRunOptions = {}): PullResult {
  const workspace = requireRemote(homeDir);
  assertWithinQuota();
  let result: PullResult;
  try {
    result = gitRemote.pull(workspace.path, opts);
  } catch (err) {
    throw new SyncServiceError(`pull failed: ${(err as Error).message}`, 502);
  }
  recheckLinks(workspace.path);
  if (!result.conflict) {
    touchLastSyncedAt(workspace.id, homeDir);
    reconcileWorkspace(workspace.path);
  }
  return result;
}

/** `GET /api/vault/git/status`. */
export function getStatus(homeDir?: string): SyncStatus {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  return gitRemote.status(workspace.path, lastSyncedAtOf(workspace.sync));
}

/** `GET /api/vault/git/key` (server mode): the public SSH key to add to the
 * git host, since the server's own keys are never used. */
export function getGitKey(): { publicKey: string } {
  if (getJotaMode() !== 'server') throw new SyncServiceError('only available in server mode', 404);
  return { publicKey: ensureGitKey().publicKey };
}
