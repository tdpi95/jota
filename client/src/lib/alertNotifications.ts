// In-app notifications for alerts (milestone 42, PLAN.md "Alerts"): while a
// jota window is open, any alert the bot couldn't deliver, or every alert
// when no bot is set up, also shows as a browser notification (works
// offline on localhost). Inside Electron the main process shows them
// natively instead, so this stays off there.

import * as api from '../api/client';
import { getJotaBridge } from './jotaBridge';

const LAST_SEEN_KEY = 'jota.alerts.lastSeq';
/** Alerts older than this when first seen are not shown (a window opened
 * the next morning shouldn't replay last night). */
const FRESH_MS = 30 * 60_000;
const POLL_MS = 30_000;

export function browserNotificationsSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window && !getJotaBridge();
}

function lastSeen(): number {
  const raw = Number(localStorage.getItem(LAST_SEEN_KEY));
  return Number.isFinite(raw) ? raw : 0;
}

/** Starts polling the alert feed; returns a stop function. `onOpen` gets
 * the in-app path of a clicked notification. */
export function startAlertNotifications(onOpen: (path: string) => void): () => void {
  if (!browserNotificationsSupported()) return () => {};
  let stopped = false;

  async function check() {
    if (stopped || Notification.permission !== 'granted') return;
    let feed: Awaited<ReturnType<typeof api.getAlertFeed>>;
    try {
      feed = await api.getAlertFeed(lastSeen());
    } catch {
      return; // server down: the offline page takes over
    }
    const now = Date.now();
    for (const alert of feed.alerts) {
      if (!alert.inApp || now - Date.parse(alert.createdAt) > FRESH_MS) continue;
      // `tag` keeps two open tabs from showing the same alert twice.
      const notification = new Notification(alert.title, { body: alert.lines.join('\n'), tag: `jota-alert-${alert.id}` });
      notification.onclick = () => {
        window.focus();
        onOpen(`/a/${alert.id}`);
        notification.close();
      };
    }
    localStorage.setItem(LAST_SEEN_KEY, String(Math.max(lastSeen(), feed.latestSeq)));
  }

  void check();
  const timer = setInterval(() => void check(), POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
