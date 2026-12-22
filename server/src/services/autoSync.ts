// Auto sync (PLAN.md "Auto sync") — the one implementation routes/autoSync.ts
// and the server's own timer call into. On a per-workspace interval it runs
// a pull and then a push for whichever provider is active (git-remote or
// WebDAV), using the same service functions as the manual Push/Pull buttons.
// Conflicts are handled exactly as a manual sync handles them: the
// conflicted files are left alone on both sides and reported. Nothing is
// ever auto-resolved.
//
// Runs inside the server process, so it keeps going with no window open.
// Only workspaces in use are synced: the one opened last and any a window is
// still on. Run results are kept in memory; a run
// that finds a conflict it hasn't reported before raises an alert
// (`onAutoSyncRun`, services/alerts.ts).


import { runInWorkspace } from '../lib/context.js';
import { HttpError } from '../lib/httpError.js';
import { forEachUser } from '../lib/users.js';
import { getHeadCommit } from '../lib/vaultGit.js';
import { readRegistry, writeRegistry, type WorkspaceEntry } from '../lib/workspaces.js';
import * as gitSyncService from './sync.js';
import * as webdavSyncService from './webdavSync.js';
import { getActiveWorkspace, getActiveWorkspaceOrThrow, workspacesInUse } from './workspaces.js';

export class AutoSyncServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'AutoSyncServiceError';
  }
}

/** The intervals Settings offers. Anything else is rejected, so a typo in a
 * hand-edited config can't turn into a sync every few seconds. */
export const AUTO_SYNC_INTERVALS = [5, 15, 30, 60] as const;

const TICK_MS = 60_000;

export interface AutoSyncRun {
  /** ISO8601 UTC, when the run finished. */
  at: string;
  ok: boolean;
  /** Set when `ok` is false: why the pull or push failed. */
  error: string | null;
  /** Files left untouched because they changed on both sides. */
  conflicts: string[];
  /** The subset of `conflicts` the previous successful run didn't report —
   * what the native notification announces, so an unresolved conflict
   * doesn't notify again on every run. */
  newConflicts: string[];
  /** True if the run rewrote local files (a pull brought something in). */
  changedLocal: boolean;
}

export interface AutoSyncStatus {
  /** Minutes between runs, or null when auto sync is off. */
  intervalMinutes: number | null;
  running: boolean;
  /** The last run in this server process for the active workspace, or null
   * if none has happened yet. */
  lastRun: AutoSyncRun | null;
}

interface WorkspaceRunState {
  running: boolean;
  lastAttemptMs: number;
  lastRun: AutoSyncRun | null;
  /** Conflicts reported by the last successful run, for `newConflicts`. */
  knownConflicts: Set<string>;
  /** ISO8601, the last time a run changed local files — exposed through
   * `GET /api/vault/head` so the client refreshes after a WebDAV pull, which
   * doesn't make a commit for the head hash to show. */
  localChangeAt: string | null;
}

const states = new Map<string, WorkspaceRunState>();

function stateOf(workspaceId: string): WorkspaceRunState {
  let state = states.get(workspaceId);
  if (!state) {
    state = { running: false, lastAttemptMs: 0, lastRun: null, knownConflicts: new Set(), localChangeAt: null };
    states.set(workspaceId, state);
  }
  return state;
}

function intervalOf(workspace: WorkspaceEntry): number | null {
  const minutes = workspace.autoSyncMinutes;
  return typeof minutes === 'number' && (AUTO_SYNC_INTERVALS as readonly number[]).includes(minutes) ? minutes : null;
}

/** `GET /api/vault/auto-sync`. */
export function getAutoSyncStatus(homeDir?: string): AutoSyncStatus {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  const state = states.get(workspace.id);
  return { intervalMinutes: intervalOf(workspace), running: state?.running ?? false, lastRun: state?.lastRun ?? null };
}

/** `PUT /api/vault/auto-sync` — `null` turns auto sync off. */
export function setAutoSyncInterval(intervalMinutes: number | null, homeDir?: string): AutoSyncStatus {
  if (intervalMinutes !== null && !(AUTO_SYNC_INTERVALS as readonly number[]).includes(intervalMinutes)) {
    throw new AutoSyncServiceError(`intervalMinutes must be one of ${AUTO_SYNC_INTERVALS.join(', ')}, or null`, 400);
  }
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === workspace.id);
  if (!entry) throw new AutoSyncServiceError(`no workspace with id ${workspace.id}`, 404);
  entry.autoSyncMinutes = intervalMinutes;
  writeRegistry(registry, homeDir);
  return getAutoSyncStatus(homeDir);
}

/** For `GET /api/vault/head`: when auto sync last changed this workspace's
 * local files, or null. */
export function getLocalChangeAt(workspaceId: string): string | null {
  return states.get(workspaceId)?.localChangeAt ?? null;
}

async function syncOnce(workspace: WorkspaceEntry, homeDir?: string): Promise<{ conflicts: string[]; changedLocal: boolean }> {
  if (workspace.sync?.provider === 'git-remote') {
    const headBefore = getHeadCommit(workspace.path);
    const pulled = gitSyncService.pull(homeDir, { unattended: true });
    // A pull that conflicts leaves local behind the remote, so a push would
    // only be rejected as non-fast-forward. Wait for the user to resolve.
    if (pulled.conflict) return { conflicts: pulled.files, changedLocal: false };
    const changedLocal = getHeadCommit(workspace.path) !== headBefore;
    gitSyncService.push(homeDir, { unattended: true });
    return { conflicts: [], changedLocal };
  }
  if (workspace.sync?.provider === 'webdav') {
    const pulled = await webdavSyncService.pull(homeDir);
    const pushed = await webdavSyncService.push(homeDir);
    const conflicts = [...new Set([...pulled.conflicts, ...pushed.conflicts])].sort();
    return { conflicts, changedLocal: pulled.synced.length > 0 };
  }
  return { conflicts: [], changedLocal: false };
}

/**
 * Runs one pull-then-push for the active workspace now, whether or not it's
 * due, and records the result. Returns null if there's nothing to sync (no
 * active workspace, no provider) or a run is already in progress.
 */
export async function runAutoSync(homeDir?: string, nowMs: number = Date.now()): Promise<AutoSyncRun | null> {
  const workspace = getActiveWorkspace(homeDir);
  if (!workspace || !workspace.sync || workspace.sync.provider === 'none') return null;
  const state = stateOf(workspace.id);
  if (state.running) return null;

  state.running = true;
  state.lastAttemptMs = nowMs;
  let run: AutoSyncRun;
  try {
    const { conflicts, changedLocal } = await syncOnce(workspace, homeDir);
    const newConflicts = conflicts.filter((f) => !state.knownConflicts.has(f));
    state.knownConflicts = new Set(conflicts);
    run = { at: new Date().toISOString(), ok: true, error: null, conflicts, newConflicts, changedLocal };
  } catch (err) {
    // A pull can succeed and the push then fail; whatever the pull brought
    // in is already on disk, so let the client refresh anyway.
    const changedLocal = workspace.sync.provider === 'webdav';
    run = { at: new Date().toISOString(), ok: false, error: (err as Error).message, conflicts: [], newConflicts: [], changedLocal };
  } finally {
    state.running = false;
  }
  state.lastRun = run;
  if (run.changedLocal) state.localChangeAt = run.at;
  for (const listener of runListeners) {
    try {
      listener(workspace, run, homeDir);
    } catch (err) {
      console.error('[auto-sync] run listener failed:', (err as Error).message);
    }
  }
  return run;
}

type AutoSyncRunListener = (workspace: WorkspaceEntry, run: AutoSyncRun, homeDir?: string) => void;
const runListeners = new Set<AutoSyncRunListener>();

/** Called after every auto-sync run; the alert service (milestone 42) uses
 * it to raise a sync-conflict alert. Returns an unsubscribe function. */
export function onAutoSyncRun(listener: AutoSyncRunListener): () => void {
  runListeners.add(listener);
  return () => runListeners.delete(listener);
}

/**
 * One scheduler tick over the workspaces in use; returns the first run made.
 */
export async function tick(homeDir?: string, nowMs: number = Date.now()): Promise<AutoSyncRun | null> {
  const runs = await Promise.all(workspacesInUse(homeDir, nowMs).map((w) => runInWorkspace(w.id, () => tickWorkspace(homeDir, nowMs))));
  return runs.find((run) => run !== null) ?? null;
}

/**
 * Runs a sync if the current workspace has auto sync on
 * and its interval has passed since the later of the last attempt (success
 * or not, so a failing remote isn't retried every tick) and the last
 * successful sync of any kind (a manual Push/Pull also resets the clock).
 */
async function tickWorkspace(homeDir: string | undefined, nowMs: number): Promise<AutoSyncRun | null> {
  const workspace = getActiveWorkspace(homeDir);
  if (!workspace || !workspace.sync || workspace.sync.provider === 'none') return null;
  const minutes = intervalOf(workspace);
  if (minutes === null) return null;

  const state = stateOf(workspace.id);
  const lastSyncedMs = workspace.sync.lastSyncedAt ? Date.parse(workspace.sync.lastSyncedAt) : 0;
  const since = Math.max(state.lastAttemptMs, Number.isNaN(lastSyncedMs) ? 0 : lastSyncedMs);
  if (nowMs - since < minutes * 60_000) return null;
  return runAutoSync(homeDir, nowMs);
}

/** Starts the once-a-minute check; returns a function that stops it. */
export function startAutoSyncScheduler(homeDir?: string): () => void {
  const timer = setInterval(() => {
    void forEachUser('auto-sync', homeDir, () => tick(homeDir));
  }, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Test-only: forget all in-memory run state. */
export function resetAutoSyncState(): void {
  states.clear();
}
