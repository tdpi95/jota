// Password hashing (milestone 51): scrypt from node:crypto, with its
// parameters stored in the hash so they can be raised later.
// Format: scrypt:<N>:<r>:<p>:<salt>:<hash>, without `$`, which Docker Compose
// would expand in JOTA_ADMIN_PASSWORD_HASH.

import crypto from 'node:crypto';

const N = 32768;
const R = 8;
const P = 1;
const KEY_BYTES = 32;
export const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 256;

function derive(password: string, salt: Buffer, n: number, r: number, p: number, bytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password.normalize('NFKC'), salt, bytes, { N: n, r, p, maxmem: 256 * n * r }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Why this can't be a password, or null. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) return `the password must have at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > MAX_PASSWORD_LENGTH) return `the password can have at most ${MAX_PASSWORD_LENGTH} characters`;
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const key = await derive(password, salt, N, R, P, KEY_BYTES);
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join(':');
}

const HASH_RE = /^scrypt:(\d{4,7}):(\d{1,2}):(\d{1,2}):([\w-]{16,}):([\w-]{32,})$/;
export function isPasswordHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_RE.test(value);
}

/** Checked when there's no such account, so that takes just as long. */
const DUMMY = `scrypt:${N}:${R}:${P}:${'A'.repeat(22)}:${'A'.repeat(43)}`;

export async function verifyPassword(password: unknown, hash: string | null): Promise<boolean> {
  const match = HASH_RE.exec(hash ?? '') ?? HASH_RE.exec(DUMMY)!;
  const text = typeof password === 'string' && password.length <= MAX_PASSWORD_LENGTH ? password : '';
  const expected = Buffer.from(match[5], 'base64url');
  const actual = await derive(text, Buffer.from(match[4], 'base64url'), Number(match[1]), Number(match[2]), Number(match[3]), expected.length);
  return crypto.timingSafeEqual(actual, expected) && isPasswordHash(hash) && text !== '';
}

/** Easy to read out or type: no look-alike characters. About 80 bits. */
export function randomCode(groups = 4, length = 4): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: groups }, () => Array.from({ length }, () => alphabet[crypto.randomInt(alphabet.length)]).join('')).join('-');
}
