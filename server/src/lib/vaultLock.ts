// One writer at a time per workspace, across processes (PLAN.md
// "Concurrent writes — milestone 22"). Every service write reads a file,
// changes it and writes it back; the app and each assistant's stdio MCP
// server are separate processes, so without this two of them could do that
// at once and one change would vanish.
//
// The lock is a SQLite transaction on an empty database in `.jota/cache`:
// the OS drops it if the process dies, so it can't be left behind.

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from './httpError.js';

const WAIT_MS = 10_000;
const held = new Set<string>();

function acquire(key: string, waitMs: number): DatabaseSync | null {
  let db: DatabaseSync | null = null;
  try {
    // Opening a workspace creates `.jota`. Without it this folder is gone or
    // was never opened, and a lock file could end up in its git history.
    if (!fs.existsSync(path.join(key, '.jota'))) return null;
    fs.mkdirSync(path.join(key, '.jota', 'cache'), { recursive: true });
    db = new DatabaseSync(path.join(key, '.jota', 'cache', 'write-lock.sqlite3'));
    db.exec(`PRAGMA busy_timeout = ${waitMs}`);
    db.exec('BEGIN IMMEDIATE');
    return db;
  } catch (err) {
    db?.close();
    if (/database is locked/i.test((err as Error).message)) {
      throw new HttpError('This workspace is busy with another change. Nothing was saved; try again in a moment.', 503, 'busy');
    }
    // The vault must work without `.jota/`: a lock that can't be made
    // (read-only cache folder, odd file system) doesn't block writing.
    console.warn(`[vaultLock] writing without a lock in ${key}:`, (err as Error).message);
    return null;
  }
}

/** Runs `fn` as the workspace's only writer. `fn` must be synchronous and
 * shouldn't wait on the network. Nested calls join the outer one. */
export function withVaultLock<T>(workspacePath: string, fn: () => T, waitMs = WAIT_MS): T {
  const key = path.resolve(workspacePath);
  if (held.has(key)) return fn();
  const db = acquire(key, waitMs);
  held.add(key);
  try {
    return fn();
  } finally {
    held.delete(key);
    db?.close(); // rolls back, which releases the lock
  }
}

/** A service function whose whole read-change-write runs under the lock of
 * the workspace it takes first. */
export function locked<F extends (workspacePath: string, ...rest: any[]) => any>(fn: F): F {
  return ((...args: Parameters<F>) => withVaultLock(args[0], () => fn.apply(undefined, args))) as F;
}
