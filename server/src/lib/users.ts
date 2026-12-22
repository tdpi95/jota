// The accounts background jobs run for (milestone 50). Local mode has one
// nameless user. In server mode they come from `JOTA_HOME/users.json`, which
// milestone 51 writes: until then there are none, so nothing runs.

import fs from 'node:fs';
import path from 'node:path';

import { isUserId, runAsUser } from './context.js';
import { getJotaMode, getServerHome } from './jotaHome.js';

export function listActiveUserIds(): (string | null)[] {
  if (getJotaMode() === 'local') return [null];
  const file = path.join(getServerHome(), 'users.json');
  if (!fs.existsSync(file)) return [];
  const { users } = JSON.parse(fs.readFileSync(file, 'utf8')) as { users?: { id?: unknown; disabled?: unknown }[] };
  // `disabled` must be plainly absent or false: anything odd counts as off.
  return (users ?? []).flatMap((u) => (isUserId(u.id) && (u.disabled === undefined || u.disabled === false) ? [u.id] : []));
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
