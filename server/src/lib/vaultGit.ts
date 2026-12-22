// Git init/commit/history/diff/revert wrapper (PLAN.md "Backup & recovery").
// Every workspace is its own git repo; this is the independent undo
// mechanism for unwanted writes (human or agent) — best-effort on the write
// path (a failed commit never blocks a file write that already succeeded),
// but a real error on the explicit revert path since that's a user-invoked
// action that deserves to be reported if it fails.

import { execFileSync } from 'node:child_process';

import { gitEnv } from './gitEnv.js';
import { currentContext } from './context.js';
import { HttpError } from './httpError.js';
import { ensureGitRepo } from './workspaces.js';
import { locked } from './vaultLock.js';

/** Whether the `git` CLI is invokable at all — every workspace's undo
 * history and remote sync depend on it (PLAN.md "Backup & recovery"), but
 * git isn't bundled with this app, so a machine that never had it installed
 * needs a clear signal rather than every commit silently no-op-ing forever.
 * Backs Settings' "git not found" notice. */
export function isGitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export interface CommitInfo {
  hash: string;
  /** ISO8601, commit date. */
  date: string;
  message: string;
}

export interface CommitChangeOptions {
  /** Who made the change: 'api' for the web UI, `mcp:<tool>` for an agent
   * tool call (PLAN.md "Backup & recovery") — history always shows whether a
   * human or an agent (and which tool) made a change. */
  origin: string;
  /** Human-readable description of the change, e.g.
   * "t_9f0e21 status doing→done (website-redesign)". Combined with `origin`
   * into `[origin] message`. */
  message: string;
  /** Paths (relative to the workspace root) to stage. Omit/empty to stage
   * everything currently changed (used for the one-time initial commit). */
  paths?: string[];
}

/** The git trailer naming which MCP client (assistant) made an `mcp:<tool>`
 * commit (milestone 46): `Jota-Client: claude-code`, in the body, so the
 * one-line subject keeps its `[origin] action target` form. */
export const CLIENT_TRAILER = 'Jota-Client';

/**
 * Stages and commits the given paths with a self-documenting message. Logs
 * and returns without throwing if git isn't installed, the repo has no
 * identity configured some other way, or there's nothing staged to commit —
 * the caller's file write already succeeded and is authoritative; versioning
 * is a safety net, not a dependency for the app to function (PLAN.md).
 */
export const commitChange = locked(function commitChange(workspacePath: string, opts: CommitChangeOptions): void {
  try {
    const addArgs = opts.paths && opts.paths.length > 0 ? opts.paths : ['-A'];
    execFileSync('git', ['add', ...addArgs], { env: gitEnv(), cwd: workspacePath, stdio: 'ignore' });

    const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { env: gitEnv(), cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (staged.trim() === '') return; // nothing changed, e.g. a re-commit of identical content

    // Which assistant: set by the MCP server around each tool call.
    const { commitClient } = currentContext();
    const trailer = opts.origin.startsWith('mcp:') && commitClient ? ['-m', `${CLIENT_TRAILER}: ${commitClient}`] : [];
    execFileSync('git', ['commit', '-m', `[${opts.origin}] ${opts.message}`, ...trailer], { env: gitEnv(), cwd: workspacePath,
      stdio: 'ignore',
    });
  } catch (err) {
    console.error(`[vaultGit] commit failed for ${workspacePath}:`, (err as Error).message);
  }
});

/**
 * Ensures the workspace is a git repo (reusing lib/workspaces.ts's
 * best-effort init) and, if it has no commits yet, makes an initial commit of
 * whatever's already there (PLAN.md: "git init it and make an initial commit
 * of whatever's already there"). Idempotent — safe to call on every
 * workspace add/open.
 */
export function ensureGitHistory(workspacePath: string): void {
  ensureGitRepo(workspacePath);
  if (getHistory(workspacePath, { limit: 1 }).length > 0) return;
  commitChange(workspacePath, { origin: 'system', message: 'initial commit' });
}

const RECORD_SEPARATOR = '\x1f';

/** Recent commits touching the workspace (or, if `path` is given, just that
 * file), most recent first. Returns `[]` for a repo with no commits yet
 * rather than throwing. */
export function getHistory(workspacePath: string, opts: { path?: string; limit?: number } = {}): CommitInfo[] {
  const args = ['log', `--pretty=format:%H${RECORD_SEPARATOR}%cI${RECORD_SEPARATOR}%s`, '-n', String(opts.limit ?? 50)];
  if (opts.path) args.push('--', opts.path);

  let output: string;
  try {
    // stderr is discarded (not just uncaptured) so an expected "no commits
    // yet" on a fresh repo doesn't spam the process's own stderr.
    output = execFileSync('git', args, { env: gitEnv(), cwd: workspacePath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return []; // not a repo yet, or no commits
  }
  if (output.trim() === '') return [];

  return output
    .trim()
    .split('\n')
    .map((line) => {
      const [hash, date, message] = line.split(RECORD_SEPARATOR);
      return { hash, date, message };
    });
}

/** One commit for the activity feed (milestone 46): subject, body (for the
 * client trailer and "This reverts commit …") and the files it touched. */
export interface RawActivityCommit {
  hash: string;
  date: string;
  subject: string;
  body: string;
  files: string[];
}

/** Commits newest first, with body and changed files: `since` (an ISO time
 * or date git understands) bounds by date, `limit` by count. `[]` when git
 * isn't there or the repo has no commits. */
export function getActivityLog(workspacePath: string, opts: { since?: string; limit?: number } = {}): RawActivityCommit[] {
  const args = ['log', '--name-only', '--no-renames', `--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f`, '-n', String(opts.limit ?? 200)];
  if (opts.since) args.push(`--since=${opts.since}`);
  let output: string;
  try {
    output = execFileSync('git', args, { env: gitEnv(), cwd: workspacePath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return [];
  }
  return output
    .split('\x1e')
    .filter((record) => record.trim() !== '')
    .map((record) => {
      const [hash, date, subject, body, names = ''] = record.split('\x1f');
      return {
        hash,
        date,
        subject,
        body: body.trim(),
        files: names
          .split('\n')
          .map((f) => f.trim())
          .filter((f) => f !== ''),
      };
    });
}

/** Whether `data` is byte-for-byte some version of `relPath` this
 * workspace has committed before — i.e. an ancestor of the file's local
 * history. Backs WebDAV sync's "the server only has an older copy of ours"
 * check (lib/sync/webdav.ts), which can't otherwise tell a stale server copy
 * from a genuinely new one once the sync baseline is gone. Compares git blob
 * ids (`hash-object` on the bytes vs. every blob `git log --raw` recorded for
 * that path), so it's one `git log` per file, never a checkout. Best-effort:
 * `false` when git isn't installed, the folder isn't a repo, or the path was
 * never committed. */
export function isInFileHistory(workspacePath: string, relPath: string, data: Buffer): boolean {
  try {
    const blob = execFileSync('git', ['hash-object', '--stdin'], { env: gitEnv(), cwd: workspacePath, input: data, stdio: ['pipe', 'pipe', 'ignore'] })
      .toString()
      .trim();
    const log = execFileSync('git', ['log', '--format=', '--raw', '--no-abbrev', '--', relPath], { env: gitEnv(), cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
    // Each --raw line is ":<mode> <mode> <old blob> <new blob> <status>\t<path>";
    // only the post-change blob counts as a version the file actually had.
    return log.split('\n').some((line) => line.split(/\s+/)[3] === blob);
  } catch {
    return false;
  }
}

/** The workspace's current commit hash, or `null` for a repo with no commits
 * yet. Backs the frontend's auto-refresh poll (PLAN.md "Frontend"): every
 * write, from either front door (`api` or `mcp:<tool>`), is a commit, so a
 * changed HEAD is a cheap, reliable signal that something outside the
 * client's own mutations touched the vault — no filesystem watcher needed. */
export function getHeadCommit(workspacePath: string): string | null {
  try {
    const output = execFileSync('git', ['rev-parse', 'HEAD'], { env: gitEnv(), cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output.trim();
  } catch {
    return null; // not a repo yet, or no commits
  }
}

/** The id comes from the request; anything else could be read by git as an
 * option (`--output=…` writes a file). */
function assertCommitId(commit: string): void {
  if (!/^[0-9a-f]{4,64}$/i.test(commit)) throw new HttpError('not a valid commit id', 400);
}

/** The patch introduced by one commit (works for the root commit too, since
 * `git show` diffs it against the empty tree). */
export function getDiff(workspacePath: string, commit: string): string {
  assertCommitId(commit);
  try {
    return execFileSync('git', ['show', commit], { env: gitEnv(), cwd: workspacePath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString().trim();
    if (/bad object|unknown revision|ambiguous argument/.test(stderr ?? '')) throw new HttpError(`no such commit: ${commit}`, 404);
    throw new Error(stderr || `no such commit: ${commit}`);
  }
}

/** An undo that can't be applied cleanly because later changes to the same
 * lines conflict with it — a 409, not a server error. */
export class RevertConflictError extends HttpError {
  constructor(message: string) {
    super(message, 409);
    this.name = 'RevertConflictError';
  }
}

function isRevertInProgress(workspacePath: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '-q', '--verify', 'REVERT_HEAD'], { env: gitEnv(), cwd: workspacePath, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reverts one commit (`git revert --no-edit`, PLAN.md) — a new undo commit,
 * not a rewrite of history, so it's safe even with later commits on top.
 * Throws with git's own stderr on failure rather than silently swallowing
 * it — unlike `commitChange`, this is a user-invoked action the caller needs
 * to know failed.
 *
 * A conflicting revert (undoing an older change to lines a later commit
 * also touched) is aborted before throwing: left alone, git stops
 * mid-revert with `<<<<<<<` conflict markers written into the markdown file
 * itself — which breaks that file's frontmatter parse (and so indexing and
 * opening it) and blocks every later auto-commit until someone resolves it
 * by hand. `git revert --abort` puts the conflicted files back to HEAD and
 * leaves any unrelated uncommitted changes alone.
 */
export const revertCommit = locked(function revertCommit(workspacePath: string, commit: string): CommitInfo {
  assertCommitId(commit);
  try {
    execFileSync('git', ['revert', '--no-edit', commit], { env: gitEnv(), cwd: workspacePath, stdio: 'pipe' });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString().trim();
    if (isRevertInProgress(workspacePath)) {
      try {
        execFileSync('git', ['revert', '--abort'], { env: gitEnv(), cwd: workspacePath, stdio: 'pipe' });
      } catch (abortErr) {
        console.error(`[vaultGit] git revert --abort failed in ${workspacePath}:`, (abortErr as Error).message);
      }
      throw new RevertConflictError(
        "Can't undo this change on its own: a later change to the same file conflicts with it. " +
          'Undo the later change(s) first (newest first), then try again. Nothing was modified.',
      );
    }
    if (/bad object|unknown revision/.test(stderr ?? '')) throw new HttpError(`no such commit: ${commit}`, 404);
    throw new Error(`git revert failed: ${stderr || (err as Error).message}`);
  }
  const [latest] = getHistory(workspacePath, { limit: 1 });
  if (!latest) throw new Error('git revert produced no commit');
  return latest;
});
