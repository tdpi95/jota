import { Notification } from 'electron';

import { asLang, syncConflictStrings } from './i18n';
import { fetchJson, keepAlive } from './notify';

// Auto sync conflict notifications (PLAN.md "Auto sync"). The sync itself
// runs inside the embedded server (server/src/services/autoSync.ts); this
// only polls its last-run result once a minute and, when a run it hasn't
// seen yet reports conflicts the previous run didn't (`newConflicts`), shows
// one native notification. Clicking it opens Settings, where the conflicts
// are listed and (for WebDAV) resolved.

const CHECK_INTERVAL_MS = 60_000;

interface AutoSyncStatus {
  lastRun: { at: string; newConflicts: string[] } | null;
}

export interface SyncNotifierOptions {
  getServerPort: () => number | null;
  onNotificationClick: () => void;
}

/** Starts the once-a-minute check; returns a function that stops it. */
export function startSyncNotifier(opts: SyncNotifierOptions): () => void {
  let lastSeenRunAt: string | null = null;

  const timer = setInterval(() => {
    const port = opts.getServerPort();
    if (port === null) return;
    (async () => {
      const base = `http://127.0.0.1:${port}/api`;
      const status = await fetchJson<AutoSyncStatus>(`${base}/vault/auto-sync`);
      const run = status?.lastRun;
      if (!run || run.at === lastSeenRunAt) return;
      lastSeenRunAt = run.at;
      if (run.newConflicts.length === 0) return;

      const pref = await fetchJson<{ language: string }>(`${base}/preferences/language`);
      const strings = syncConflictStrings(asLang(pref?.language));
      const body = run.newConflicts.length === 1 ? strings.oneBody(run.newConflicts[0]) : strings.manyBody(run.newConflicts.length);
      keepAlive(new Notification({ title: strings.title, body })).on('click', opts.onNotificationClick).show();
    })().catch((err) => {
      console.error('[sync-notifier] check failed:', err);
    });
  }, CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
}
