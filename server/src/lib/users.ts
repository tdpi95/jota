// The accounts file (`JOTA_HOME/users.json`, server mode) and running
// background work once per account. Local mode has one nameless user.
// Creating and changing accounts: services/accounts.ts.

import path from 'node:path';

import { currentContext, isUserId, runAsUser } from './context.js';
import { getJotaMode, getServerHome } from './jotaHome.js';
import { readPrivateJson, writePrivateJson } from './privateFile.js';

export type UserRole = 'admin' | 'user';

export interface UserRecord {
  id: string;
  /** Lowercase; names the workspace folder, so it never changes. */
  username: string;
  /** Lowercase; only another name to sign in with. */
  email: string | null;
  role: UserRole;
  /** Null when a proxy signs people in and no password was ever set. */
  passwordHash: string | null;
  /** Set while the password is one an admin handed out (ISO). */
  temporaryUntil: string | null;
  disabled: boolean;
  quotaMb: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

const usersFile = () => path.join(getServerHome(), 'users.json');

export function readUsers(): UserRecord[] {
  const users = readPrivateJson<{ users?: UserRecord[] }>(usersFile())?.users ?? [];
  if (!Array.isArray(users)) throw new Error('users.json is damaged');
  return users;
}

export function writeUsers(users: UserRecord[]): void {
  writePrivateJson(usersFile(), { users });
}

export function findUser(id: string | null): UserRecord | null {
  return (id !== null && readUsers().find((u) => u.id === id)) || null;
}

/** `disabled` must be plainly absent or false: anything odd counts as off. */
export function isActiveUser(user: { id?: unknown; disabled?: unknown }): boolean {
  return isUserId(user.id) && (user.disabled === undefined || user.disabled === false);
}

/** Server mode: the account this work is for. */
export function currentUser(): UserRecord {
  const user = findUser(currentContext().userId);
  if (!user) throw new Error('no user for this work');
  return user;
}

export function listActiveUserIds(): (string | null)[] {
  if (getJotaMode() === 'local') return [null];
  return readUsers()
    .filter(isActiveUser)
    .map((u) => u.id);
}

/**
 * Runs a background job once per user, side by side, each in its own
 * context. One user's failure is logged and never stops the others. With
 * `homeDir` (tests) it runs once, for that scratch home.
 */
export async function forEachUser(label: string, homeDir: string | undefined, job: () => unknown): Promise<void> {
  let ids: (string | null)[];
  try {
    ids = homeDir !== undefined ? [null] : listActiveUserIds();
  } catch (err) {
    console.error(`[${label}] could not read the accounts:`, (err as Error).message);
    return;
  }
  await Promise.all(
    ids.map(async (id) => {
      try {
        await runAsUser(id, job);
      } catch (err) {
        console.error(`[${label}] failed${id ? ` for ${id}` : ''}:`, (err as Error).message);
      }
    }),
  );
}
