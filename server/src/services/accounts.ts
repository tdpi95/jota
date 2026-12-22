// Accounts on a self-hosted server (milestone 51, PLAN.md "Accounts"). An
// admin adds people by username or email; there is no sign-up. Used by the
// admin routes and the `jota users` command.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { runAsUser } from '../lib/context.js';
import { HttpError } from '../lib/httpError.js';
import { getJotaMode, getServerHome } from '../lib/jotaHome.js';
import { hashPassword, isPasswordHash, passwordProblem, randomCode } from '../lib/password.js';
import { getAuthMethod, getWorkspacesRoot } from '../lib/serverConfig.js';
import { endUserSessions } from '../lib/sessions.js';
import { currentUser, isActiveUser, readUsers, writeUsers, type UserRecord, type UserRole } from '../lib/users.js';
import { actor, logAccount } from '../lib/accountLog.js';
import { deleteGrants } from '../lib/agentGrants.js';
import { folderSizeOf } from '../lib/diskUsage.js';

const TEMPORARY_DAYS = 7;

/** What an admin sees of an account: nothing of its content. */
export interface AccountView {
  id: string;
  username: string;
  email: string | null;
  role: UserRole;
  disabled: boolean;
  /** Still on the temporary password; `temporaryExpired` when it's too old. */
  temporary: boolean;
  temporaryExpired: boolean;
  quotaMb: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export function accountView(user: UserRecord): AccountView {
  const { id, username, email, role, disabled, temporaryUntil, quotaMb, createdAt, lastLoginAt } = user;
  return { id, username, email, role, disabled, temporary: temporaryUntil !== null, temporaryExpired: isExpired(user), quotaMb, createdAt, lastLoginAt };
}

export function isExpired(user: UserRecord): boolean {
  return user.temporaryUntil !== null && !(Date.parse(user.temporaryUntil) > Date.now());
}

// --- Names ---

/** Also a folder name on any OS: no leading or trailing dot, no `..`. */
const USERNAME_RE = /^(?!.*\.\.)[a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?$/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/;

function parseUsername(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!USERNAME_RE.test(name) || WINDOWS_RESERVED.test(name)) {
    throw new HttpError('a username has 1 to 32 characters: letters without accents, digits, dots, dashes and underscores, starting and ending with a letter or digit', 400);
  }
  return name;
}

function parseEmail(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254) throw new HttpError('that is not an email address', 400);
  return email;
}

function parseRole(value: unknown): UserRole {
  if (value !== 'admin' && value !== 'user') throw new HttpError('role must be admin or user', 400);
  return value;
}

function parseQuota(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new HttpError('quotaMb must be a whole number of megabytes, or null', 400);
  return value;
}

const folderOf = (username: string) => path.join(getWorkspacesRoot(), username);

function folderInUse(username: string): boolean {
  try {
    return fs.readdirSync(folderOf(username)).length > 0;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** From the part before the `@`, with a number added if it's taken. */
function usernameFromEmail(email: string, users: UserRecord[]): string {
  const base =
    email
      .split('@')[0]
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/\.{2,}/g, '.')
      .slice(0, 28)
      .replace(/^[._-]+|[._-]+$/g, '') || 'user';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}${n}`;
    if (!WINDOWS_RESERVED.test(name) && !users.some((u) => u.username === name) && !folderInUse(name)) return name;
  }
}

/** By username or email. A username can't contain `@`, so they never clash. */
export function findByLogin(login: unknown): UserRecord | null {
  if (typeof login !== 'string') return null;
  const wanted = login.trim().toLowerCase();
  return (wanted !== '' && readUsers().find((u) => u.username === wanted || u.email === wanted)) || null;
}

// --- Creating ---

export interface NewAccount {
  username?: unknown;
  email?: unknown;
  role?: unknown;
  quotaMb?: unknown;
  /** The username's folder already has files: give them to this account. */
  useExistingFolder?: unknown;
}

function addUser(input: NewAccount, credentials: Pick<UserRecord, 'passwordHash' | 'temporaryUntil'>, users: UserRecord[]): UserRecord {
  const email = parseEmail(input.email);
  if (!input.username && !email) throw new HttpError('enter a username or an email', 400);
  const username = input.username ? parseUsername(input.username) : usernameFromEmail(email!, users);
  if (users.some((u) => u.username === username)) throw new HttpError(`the username ${username} is taken`, 409);
  if (email && users.some((u) => u.email === email)) throw new HttpError(`${email} already has an account`, 409);
  // The folder may be a deleted account's: never hand it over silently.
  if (input.useExistingFolder !== true && folderInUse(username)) {
    throw new HttpError(`a folder for ${username} already has files in it`, 409, 'folder-exists');
  }
  const user: UserRecord = {
    id: `u_${crypto.randomBytes(8).toString('hex')}`,
    username,
    email,
    role: parseRole(input.role ?? 'user'),
    ...credentials,
    disabled: false,
    quotaMb: parseQuota(input.quotaMb),
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  fs.mkdirSync(folderOf(username), { recursive: true });
  writeUsers([...users, user]);
  return user;
}

async function newTemporaryPassword(): Promise<{ password: string; fields: Pick<UserRecord, 'passwordHash' | 'temporaryUntil'> }> {
  const password = randomCode();
  const temporaryUntil = new Date(Date.now() + TEMPORARY_DAYS * 86_400_000).toISOString();
  return { password, fields: { passwordHash: await hashPassword(password), temporaryUntil } };
}

/** The temporary password is returned once and never stored readable. Null
 * when a proxy signs people in. */
export async function createAccount(input: NewAccount): Promise<{ account: AccountView; temporaryPassword: string | null }> {
  const made = getAuthMethod() === 'proxy' ? null : await newTemporaryPassword();
  const user = addUser(input, made?.fields ?? { passwordHash: null, temporaryUntil: null }, readUsers());
  logAccount(`${user.username} (${user.role}) added by ${actor()}`);
  return { account: accountView(user), temporaryPassword: made?.password ?? null };
}

/** First run: the first admin, who picks their own password. */
export async function createFirstAdmin(input: { username?: unknown; email?: unknown; password?: unknown }): Promise<UserRecord> {
  const problem = passwordProblem(input.password);
  if (problem) throw new HttpError(problem, 400);
  const passwordHash = await hashPassword(input.password as string);
  const users = readUsers(); // after the hashing: two requests can race
  if (users.length > 0) throw new HttpError('jota is already set up', 409);
  const user = addUser({ ...input, role: 'admin', useExistingFolder: true }, { passwordHash, temporaryUntil: null }, users);
  logAccount(`${user.username} (admin) added with the setup code`);
  return user;
}

/** `JOTA_ADMIN_USER` with `JOTA_ADMIN_PASSWORD_HASH` (or a proxy login):
 * the first admin without the setup page. Only when there are no accounts. */
export function createAdminFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const login = env.JOTA_ADMIN_USER?.trim();
  if (!login || readUsers().length > 0) return false;
  const hash = env.JOTA_ADMIN_PASSWORD_HASH?.trim();
  if (getAuthMethod(env) === 'password' && !isPasswordHash(hash)) {
    throw new Error('JOTA_ADMIN_USER needs JOTA_ADMIN_PASSWORD_HASH, made with `jota users hash`');
  }
  const name = login.includes('@') ? { email: login } : { username: login };
  const user = addUser({ ...name, role: 'admin', useExistingFolder: true }, { passwordHash: isPasswordHash(hash) ? hash : null, temporaryUntil: null }, []);
  logAccount(`${user.username} (admin) added from JOTA_ADMIN_USER`);
  return true;
}

// --- Changing ---

export function getAccount(id: string): UserRecord {
  const user = readUsers().find((u) => u.id === id);
  if (!user) throw new HttpError('no such account', 404);
  return user;
}

export function listAccounts(): (AccountView & { usedBytes: number })[] {
  return readUsers().map((u) => ({ ...accountView(u), usedBytes: folderSizeOf(folderOf(u.username)) }));
}

export function patchUser(id: string, change: (user: UserRecord, users: UserRecord[]) => Partial<UserRecord>): UserRecord {
  const users = readUsers();
  const user = users.find((u) => u.id === id);
  if (!user) throw new HttpError('no such account', 404);
  const hasAdmin = () => users.some((u) => u.role === 'admin' && isActiveUser(u));
  const hadAdmin = hasAdmin();
  Object.assign(user, change(user, users));
  if (hadAdmin && !hasAdmin()) throw new HttpError('there must be at least one active admin', 409);
  writeUsers(users);
  return user;
}

export interface AccountPatch {
  email?: unknown;
  role?: unknown;
  disabled?: unknown;
  quotaMb?: unknown;
}

/** Bots are started and stopped through here, so this file doesn't pull
 * the whole server into `jota users`. */
type ActiveListener = (userId: string, active: boolean) => void;
let onActiveChange: ActiveListener = () => {};
export function setAccountActiveListener(listener: ActiveListener): void {
  onActiveChange = listener;
}

export function updateAccount(id: string, patch: AccountPatch): AccountView {
  const before = getAccount(id);
  const user = patchUser(id, (_user, users) => {
    const next: Partial<UserRecord> = {};
    if (patch.email !== undefined) {
      next.email = parseEmail(patch.email);
      if (next.email && users.some((u) => u.id !== id && u.email === next.email)) throw new HttpError(`${next.email} already has an account`, 409);
    }
    if (patch.role !== undefined) next.role = parseRole(patch.role);
    if (patch.quotaMb !== undefined) next.quotaMb = parseQuota(patch.quotaMb);
    if (patch.disabled !== undefined) {
      if (typeof patch.disabled !== 'boolean') throw new HttpError('disabled must be true or false', 400);
      next.disabled = patch.disabled;
    }
    return next;
  });
  const changes = [
    user.email !== before.email && 'email changed',
    user.role !== before.role && `made ${user.role}`,
    user.disabled !== before.disabled && (user.disabled ? 'disabled' : 'enabled'),
    user.quotaMb !== before.quotaMb && 'space limit changed',
  ].filter(Boolean);
  if (changes.length > 0) logAccount(`${user.username}: ${changes.join(', ')} by ${actor()}`);
  if (user.disabled) endUserSessions(id);
  if (user.disabled !== before.disabled) onActiveChange(id, !user.disabled);
  return accountView(user);
}

/** A forgotten password: signs the person out and gives them a new
 * temporary one. */
export async function resetPassword(id: string): Promise<{ account: AccountView; temporaryPassword: string }> {
  if (getAuthMethod() === 'proxy') throw new HttpError('people sign in through your proxy, not with a jota password', 409);
  const { password, fields } = await newTemporaryPassword();
  const user = patchUser(id, () => fields);
  endUserSessions(id);
  logAccount(`${user.username}: password reset by ${actor()}`);
  return { account: accountView(user), temporaryPassword: password };
}

/** Removes the account and its settings. Its workspaces stay on disk unless
 * `deleteFiles`. */
export function deleteAccount(id: string, deleteFiles: boolean): void {
  const user = getAccount(id);
  // Same rule and message as disabling the last admin.
  patchUser(id, () => ({ disabled: true }));
  endUserSessions(id);
  deleteGrants((g) => g.userId === id);
  onActiveChange(id, false);
  writeUsers(readUsers().filter((u) => u.id !== id));
  fs.rmSync(path.join(getServerHome(), 'users', id), { recursive: true, force: true });
  logAccount(`${user.username} deleted by ${actor()}${deleteFiles ? ', with their files' : ''}`);
  if (deleteFiles) fs.rmSync(folderOf(user.username), { recursive: true, force: true });
}

/** For admin routes. A 404, like any address that isn't there for you. */
export function requireAdmin(): UserRecord {
  if (getJotaMode() !== 'server') throw new HttpError('only available in server mode', 404);
  const user = currentUser();
  if (user.role !== 'admin') throw new HttpError('not found', 404);
  return user;
}

/** Runs `check` as every other account, disabled ones included. */
export function someOtherAccount(check: () => boolean): boolean {
  const me = currentUser().id;
  return readUsers().some((u) => u.id !== me && runAsUser(u.id, check));
}
