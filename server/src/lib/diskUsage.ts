// How much disk an account uses, and its optional limit (milestone 51).

import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from './httpError.js';
import { getJotaMode } from './jotaHome.js';
import { currentUser } from './users.js';
import { userWorkspacesDir } from './vaultPaths.js';

const CACHE_MS = 60_000;
const cache = new Map<string, { bytes: number; at: number }>();

function measure(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += measure(full);
    else if (entry.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {
        /* removed meanwhile */
      }
    }
  }
  return total;
}

export function folderSizeOf(dir: string, now = Date.now()): number {
  const known = cache.get(dir);
  if (known && now - known.at < CACHE_MS) return known.bytes;
  const bytes = measure(dir);
  cache.set(dir, { bytes, at: now });
  return bytes;
}

/** Before what can grow quickly: uploads, pulls and new workspaces. Writing
 * text is never refused, so a full account can't lose what's being typed. */
export function assertWithinQuota(extraBytes = 0): void {
  if (getJotaMode() !== 'server') return;
  const { quotaMb } = currentUser();
  if (quotaMb === null || quotaMb === undefined) return;
  const dir = userWorkspacesDir();
  const used = folderSizeOf(dir) + extraBytes;
  if (used > quotaMb * 1024 * 1024) throw new HttpError(`your ${quotaMb} MB of space is full; delete something or ask an admin for more`, 507);
  const known = cache.get(dir);
  if (known) known.bytes += extraBytes;
}

/** Test-only. */
export function resetDiskUsage(): void {
  cache.clear();
}
