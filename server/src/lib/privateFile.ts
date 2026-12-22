// Owner-only JSON files in JOTA_HOME (accounts, sessions, server settings).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Renamed into place, so a reader (the `jota users` command, say) never
 * sees half a file and a crash can't leave one. */
export function writePrivateJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

/** Null when the file doesn't exist. A damaged file throws: guessing at
 * "no accounts" would reopen first-run setup. */
export function readPrivateJson<T>(file: string): T | null {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  return JSON.parse(raw) as T;
}
