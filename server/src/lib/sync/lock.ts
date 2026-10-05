// Per-workspace sync lock (PLAN.md "Auto sync"). WebDAV push/pull/resolve
// are async and each re-lists the remote and rewrites its baseline file, so
// two of them interleaving — a scheduled auto sync landing mid manual Push,
// say — could each act on a stale diff. Everything that transfers files for
// a workspace runs through here, one at a time, in call order. Git-remote
// calls are synchronous (execFileSync) and can't interleave in this process
// to begin with, so they don't need it.

const tails = new Map<string, Promise<unknown>>();

export function withSyncLock<T>(workspacePath: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(workspacePath) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(fn);
  const tail = result.catch(() => undefined);
  tails.set(workspacePath, tail);
  // Drop the entry once nothing else has queued behind this call.
  void tail.then(() => {
    if (tails.get(workspacePath) === tail) tails.delete(workspacePath);
  });
  return result;
}
