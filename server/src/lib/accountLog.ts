// What happened to accounts, for whoever runs the server: sign-ins, passwords,
// changes by an admin, assistants connecting. Goes to the server's output and
// to `JOTA_HOME/logs/accounts.log`, which `jota users log` prints. Never a
// password, code or token, nor what someone typed as an unknown username: it
// may have been their password.

import fs from 'node:fs';
import path from 'node:path';

import { currentContext } from './context.js';
import { getJotaMode } from './jotaHome.js';
import { logsDir } from './launcher.js';
import { findUser } from './users.js';

const MAX_BYTES = 5 * 1024 * 1024;
let printing = true;

/** For `jota users`, whose own output says what it did. */
export function onlyLogToFile(): void {
  printing = false;
}

export const accountLogPath = () => path.join(logsDir(), 'accounts.log');

/** Who is doing this: the signed-in account, or nobody (the command line). */
export function actor(): string {
  const { userId } = currentContext();
  return userId === null ? 'the command line' : (findUser(userId)?.username ?? userId);
}

export function logAccount(event: string, address?: string): void {
  if (getJotaMode() !== 'server') return;
  // One event, one line, whatever a name holds.
  const line = `${new Date().toISOString()} ${event}${address ? ` from ${address}` : ''}`.replace(/\p{C}+/gu, ' ');
  if (printing) console.log(`[accounts] ${line}`);
  try {
    const file = accountLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch (err) {
    // A full disk mustn't lock people out.
    console.error('[accounts] could not write the log:', (err as Error).message);
  }
}
