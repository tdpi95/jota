// Signing in (milestone 51, PLAN.md "Accounts"): jota's own password login,
// or a trusted reverse proxy naming the person in a header.

import type { Request, Response } from 'express';
import crypto from 'node:crypto';

import { logAccount } from '../lib/accountLog.js';
import { HttpError } from '../lib/httpError.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { hashPassword, passwordProblem, randomCode, verifyPassword } from '../lib/password.js';
import { clearAttempts, countAttempt } from '../lib/rateLimit.js';
import { getAuthHeader, getAuthMethod } from '../lib/serverConfig.js';
import { isAllowedPublicHost } from '../lib/serverRequestGuard.js';
import { createSession, endSession, endUserSessions, SESSION_MAX_AGE_MS, sessionUser } from '../lib/sessions.js';
import { findUser, isActiveUser, readUsers, type UserRecord } from '../lib/users.js';
import { accountView, createAdminFromEnv, createFirstAdmin, findByLogin, isExpired, patchUser, type AccountView } from './accounts.js';

// --- The cookie ---

/** `__Host-`: the browser only accepts it over HTTPS, for this exact host.
 * Plain on localhost, which browsers treat as safe without HTTPS. */
const cookieName = (req: Request) => (isAllowedPublicHost(req.headers.host) ? '__Host-jota' : 'jota_session');

function readToken(req: Request): string | null {
  const name = cookieName(req);
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

function setCookie(req: Request, res: Response, token: string | null): void {
  const options = { httpOnly: true, sameSite: 'lax' as const, secure: isAllowedPublicHost(req.headers.host), path: '/' };
  if (token) res.cookie(cookieName(req), token, { ...options, maxAge: SESSION_MAX_AGE_MS });
  else res.clearCookie(cookieName(req), options);
}

// --- Who a request is from ---

function isFromTrustedProxy(req: Request): boolean {
  const trusts = req.app.get('trust proxy fn') as (address: string, hop: number) => boolean;
  return trusts(req.socket.remoteAddress ?? '', 0);
}

export function signedInUser(req: Request): UserRecord | null {
  if (getAuthMethod() === 'proxy') {
    if (!isFromTrustedProxy(req)) return null;
    const user = findByLogin(req.get(getAuthHeader()));
    return user && isActiveUser(user) ? user : null;
  }
  const token = readToken(req);
  const user = token ? findUser(sessionUser(token)) : null;
  return user && isActiveUser(user) && !isExpired(user) ? user : null;
}

export const mustChangePassword = (user: UserRecord) => getAuthMethod() === 'password' && user.temporaryUntil !== null;

// --- First run ---

let setupCode: string | null = null;

/** Called at start. Prints the code the setup page asks for, so only
 * someone who can read the server's log can claim a new server. */
export function prepareFirstRun(log: (line: string) => void = console.log): void {
  setupCode = null;
  if (createAdminFromEnv()) log('created the first admin from JOTA_ADMIN_USER');
  if (readUsers().length > 0) return;
  if (getAuthMethod() === 'proxy') throw new Error('JOTA_AUTH=proxy needs JOTA_ADMIN_USER for the first admin');
  setupCode = randomCode(3);
  log(`jota has no accounts yet. Open it in a browser and enter this setup code: ${setupCode}`);
}

export interface AuthStatus {
  mode: 'local' | 'server';
  method: 'password' | 'proxy';
  setupNeeded: boolean;
  account: AccountView | null;
  mustChangePassword: boolean;
}

export function getAuthStatus(req: Request): AuthStatus {
  if (getJotaMode() === 'local') return { mode: 'local', method: 'password', setupNeeded: false, account: null, mustChangePassword: false };
  const user = signedInUser(req);
  return {
    mode: 'server',
    method: getAuthMethod(),
    setupNeeded: !user && readUsers().length === 0,
    account: user && accountView(user),
    mustChangePassword: user !== null && mustChangePassword(user),
  };
}

function limited(res: Response, limits: Record<string, number>): void {
  const wait = countAttempt(limits);
  if (wait === null) return;
  // Once per address and quarter of an hour, or guessing would flood the log.
  if (countAttempt({ [`logged:${res.req.ip}`]: 1 }) === null) logAccount('too many attempts, now refused', res.req.ip);
  res.set('Retry-After', String(wait));
  throw new HttpError(`too many attempts; try again in ${Math.ceil(wait / 60)} min`, 429, 'too-many-attempts');
}

const addressKey = (req: Request) => `address:${req.ip ?? ''}`;

export async function setUp(req: Request, res: Response): Promise<void> {
  limited(res, { [addressKey(req)]: 30, setup: 100 });
  if (setupCode === null || readUsers().length > 0) throw new HttpError('jota is already set up', 409);
  const { code, username, email, password } = (req.body ?? {}) as Record<string, unknown>;
  const given = Buffer.from(typeof code === 'string' ? code.trim().toLowerCase() : '');
  const expected = Buffer.from(setupCode);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    logAccount('wrong setup code', req.ip);
    throw new HttpError('wrong setup code; it is in the server\'s log', 403);
  }
  const user = await createFirstAdmin({ username, email, password });
  setupCode = null;
  startSession(req, res, user);
}

// --- Signing in and out ---

function requirePasswordLogin(): void {
  if (getJotaMode() !== 'server') throw new HttpError('only available in server mode', 404);
  if (getAuthMethod() === 'proxy') throw new HttpError('sign in through your proxy', 409);
}

function startSession(req: Request, res: Response, user: UserRecord): void {
  const old = readToken(req);
  if (old) endSession(old);
  patchUser(user.id, () => ({ lastLoginAt: new Date().toISOString() }));
  setCookie(req, res, createSession(user.id));
}

export async function signIn(req: Request, res: Response): Promise<void> {
  requirePasswordLogin();
  const { login, password } = (req.body ?? {}) as Record<string, unknown>;
  const user = findByLogin(login);
  // Username and email share one count. The account's own limit is far
  // higher, so someone else guessing doesn't soon lock the owner out.
  const account = `account:${user?.id ?? String(login).trim().toLowerCase().slice(0, 254)}`;
  const address = addressKey(req);
  limited(res, { [`${account}|${address}`]: 10, [address]: 30, [account]: 100 });
  const correct = await verifyPassword(password, user?.passwordHash ?? null);
  const current = user && findUser(user.id); // may have changed meanwhile
  if (!correct || !current || !isActiveUser(current) || current.passwordHash !== user.passwordHash) {
    logAccount(user ? `failed sign-in as ${user.username}` : 'failed sign-in with an unknown username', req.ip);
    throw new HttpError('wrong username, email or password', 401, 'wrong-login');
  }
  if (isExpired(current)) throw new HttpError('this temporary password has expired; ask an admin for a new one', 401, 'temporary-expired');
  clearAttempts([`${account}|${address}`, account], [address]);
  startSession(req, res, current);
  logAccount(`${current.username} signed in`, req.ip);
}

export function signOut(req: Request, res: Response, everywhere = false): void {
  requirePasswordLogin();
  const token = readToken(req);
  const user = signedInUser(req);
  if (token) endSession(token);
  if (everywhere && user) {
    endUserSessions(user.id);
    logAccount(`${user.username} signed out everywhere`, req.ip);
  }
  setCookie(req, res, null);
}

/** Also the first sign-in, when a temporary password must be replaced.
 * Other devices are signed out. */
export async function changePassword(req: Request, res: Response): Promise<void> {
  requirePasswordLogin();
  const user = signedInUser(req);
  if (!user) throw new HttpError('sign in first', 401, 'sign-in');
  const { currentPassword, newPassword } = (req.body ?? {}) as Record<string, unknown>;
  const key = `change:${user.id}`;
  limited(res, { [key]: 10 });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    logAccount(`${user.username}: wrong current password when changing it`, req.ip);
    throw new HttpError('the current password is wrong', 403, 'wrong-password');
  }
  const problem = passwordProblem(newPassword);
  if (problem) throw new HttpError(problem, 400);
  if (newPassword === currentPassword) throw new HttpError('choose a different password', 400);
  const passwordHash = await hashPassword(newPassword as string);
  patchUser(user.id, (now) => {
    if (now.passwordHash !== user.passwordHash || !isActiveUser(now)) throw new HttpError('the password was changed meanwhile; sign in again', 409);
    return { passwordHash, temporaryUntil: null };
  });
  clearAttempts([key]);
  endUserSessions(user.id);
  logAccount(`${user.username} changed their password`, req.ip);
  setCookie(req, res, createSession(user.id));
}
