import { Notification } from 'electron';

import { alertActionStrings, asLang, type Lang } from './i18n';
import { fetchJson, keepAlive } from './notify';

// Alerts (milestone 42, PLAN.md "Alerts"): the scheduler moved into the
// server (server/src/services/alerts.ts), which sends alerts to a chat bot.
// This only shows, as native notifications, the alerts the bot didn't get
// (or all of them when no bot is set up) — what a browser window does with
// the Notification API, but working while the window is hidden in the tray.

const CHECK_INTERVAL_MS = 30_000;
/** On start, alerts older than this aren't replayed. */
const FRESH_MS = 30 * 60_000;

interface AlertView {
  id: string;
  seq: number;
  title: string;
  lines: string[];
  createdAt: string;
  inApp: boolean;
  canSnooze: boolean;
}

export interface AlertNotifierOptions {
  getServerPort: () => number | null;
  /** Shows the window on `path` (the alert's `/a/<id>` link page). */
  onOpen: (path: string) => void;
  /** The app-wide language changed since the last check: the tray relabels. */
  onLanguageChange?: (lang: Lang) => void;
}

/** Starts the poll; returns a function that stops it. */
export function startAlertNotifier(opts: AlertNotifierOptions): () => void {
  let lastSeq = 0;
  let lastLanguage: Lang | undefined;

  const check = async () => {
    const port = opts.getServerPort();
    if (port === null) return;
    const base = `http://127.0.0.1:${port}/api`;

    const pref = await fetchJson<{ language: string }>(`${base}/preferences/language`);
    const language = asLang(pref?.language);
    if (lastLanguage !== undefined && language !== lastLanguage) opts.onLanguageChange?.(language);
    lastLanguage = language;

    const feed = await fetchJson<{ alerts: AlertView[]; latestSeq: number }>(`${base}/alerts/feed?after=${lastSeq}`);
    if (!feed) return;
    const now = Date.now();
    const strings = alertActionStrings(language);
    for (const alert of feed.alerts) {
      if (!alert.inApp || now - Date.parse(alert.createdAt) > FRESH_MS) continue;
      // `actions` only render on macOS/Windows; elsewhere the click opens
      // the alert bar, which has the same Snooze.
      keepAlive(
        new Notification({
          title: alert.title,
          body: alert.lines.join('\n'),
          actions: alert.canSnooze ? [{ type: 'button', text: strings.snooze }] : [],
        }),
      )
        .on('click', () => opts.onOpen(`/a/${alert.id}`))
        .on('action', () => {
          void fetchJson(`${base}/alerts/${encodeURIComponent(alert.id)}/snooze`, { method: 'POST' });
        })
        .show();
    }
    lastSeq = Math.max(lastSeq, feed.latestSeq);
  };

  const timer = setInterval(() => {
    check().catch((err) => console.error('[alerts] check failed:', err));
  }, CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
}
