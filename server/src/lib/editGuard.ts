// Edits based on something that has changed since (PLAN.md "Concurrent
// writes — milestone 22"). Two ways to say what an edit was based on:
//
// - `base` (the app): the fields' values when editing began. Fields the
//   user didn't touch are left alone; only a field changed on both sides is
//   refused, so an assistant's change to a due date survives a title edit.
// - `expectedVersion` (assistants): the `version` they read. Any change to
//   the item since then is refused.
//
// Leaving both out keeps the plain "last write wins".

import { createHash } from 'node:crypto';

import { HttpError } from './httpError.js';

export interface EditGuard {
  base?: Record<string, unknown>;
  expectedVersion?: string;
}

/** Key order, empty fields and outer whitespace vary between an item just
 * saved and the same item read back, so they don't count as differences. */
function canonical(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.replace(/\r\n/g, '\n').trim();
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined && v !== null);
    return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Changes whenever the item's content does. */
export function versionOf(item: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(item))).digest('hex').slice(0, 12);
}

export class ChangedElsewhereError extends HttpError {
  constructor(what: string, public readonly details: { fields: string[]; current: Record<string, unknown> }) {
    super(`${what} was changed elsewhere since you started editing it. Nothing was saved.`, 409, 'changed-elsewhere');
  }
}

/** The part of `input` to apply on top of `current` (the item's editable
 * fields as they are now), or an error if it was based on something else.
 * `item` is what `versionOf` was given when the item was read. */
export function guardEdit<T extends EditGuard>(what: string, input: T, current: Record<string, unknown>, item: unknown): T {
  const { base, expectedVersion } = input;
  if (expectedVersion !== undefined && expectedVersion !== versionOf(item)) {
    throw new HttpError(
      `${what} has changed since you read it. Nothing was saved. Read it again, redo your change on top of the new content, and pass its new version.`,
      409,
      'changed-elsewhere',
    );
  }
  if (base === undefined) return input;
  if (typeof base !== 'object' || base === null || Array.isArray(base)) throw new HttpError('base must be an object', 400);

  const result = { ...input };
  const fields: string[] = [];
  for (const key of Object.keys(current)) {
    const next = (input as Record<string, unknown>)[key];
    if (next === undefined || !Object.hasOwn(base, key)) continue;
    // Exact, so an edit that only adds a line break still counts as one.
    if (JSON.stringify(next) === JSON.stringify(base[key])) delete (result as Record<string, unknown>)[key];
    else if (!same(base[key], current[key]) && !same(next, current[key])) fields.push(key);
  }
  if (fields.length > 0) throw new ChangedElsewhereError(what, { fields, current });
  return result;
}
