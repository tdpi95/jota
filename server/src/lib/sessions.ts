// Sign-in sessions (`JOTA_HOME/sessions.json`, milestone 51). Only a hash of
// each session's token is stored, so the file can't be used to sign in.

import crypto from 'node:crypto';
import path from 'node:path';

import { getServerHome } from './jotaHome.js';
import { readPrivateJson, writePrivateJson } from './privateFile.js';

const DAY_MS = 86_400_000;
/** Signed out after this long unused… */
const IDLE_DAYS = 30;
/** …and after this long in any case. */
const MAX_DAYS = 180;
export const SESSION_MAX_AGE_MS = MAX_DAYS * DAY_MS;
const TOUCH_MS = 60 * 60_000;

interface Session {
  hash: string;
  userId: string;
  createdAt: number;
  lastSeenAt: number;
}

const sessionsFile = () => path.join(getServerHome(), 'sessions.json');
const hashOf = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const alive = (s: Session, now: number) => now - s.lastSeenAt < IDLE_DAYS * DAY_MS && now - s.createdAt < MAX_DAYS * DAY_MS;

function read(): Session[] {
  return readPrivateJson<{ sessions: Session[] }>(sessionsFile())?.sessions ?? [];
}
function write(sessions: Session[]): void {
  writePrivateJson(sessionsFile(), { sessions });
}

/** Returns the token for the cookie. */
export function createSession(userId: string, now = Date.now()): string {
  const token = crypto.randomBytes(32).toString('base64url');
  write([...read().filter((s) => alive(s, now)), { hash: hashOf(token), userId, createdAt: now, lastSeenAt: now }]);
  return token;
}

/** Whose session this is, or null. */
export function sessionUser(token: string, now = Date.now()): string | null {
  const sessions = read();
  const hash = hashOf(token);
  const session = sessions.find((s) => s.hash === hash);
  if (!session || !alive(session, now)) return null;
  if (now - session.lastSeenAt > TOUCH_MS) {
    session.lastSeenAt = now;
    write(sessions);
  }
  return session.userId;
}

export function endSession(token: string): void {
  const hash = hashOf(token);
  write(read().filter((s) => s.hash !== hash));
}

/** Signs an account out everywhere, except the session of `keepToken`. */
export function endUserSessions(userId: string, keepToken?: string | null): void {
  const keep = keepToken ? hashOf(keepToken) : null;
  write(read().filter((s) => s.userId !== userId || s.hash === keep));
}
