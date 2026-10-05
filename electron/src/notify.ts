import { Notification } from 'electron';

// Helpers shared by the main-process pollers that show native notifications
// (reminder.ts, syncNotifier.ts).

// Electron's docs: a `Notification` that gets garbage-collected loses its
// click/action handlers. Held here until it's dismissed or acted on.
const liveNotifications = new Set<Notification>();

export function keepAlive(notification: Notification): Notification {
  liveNotifications.add(notification);
  const release = () => liveNotifications.delete(notification);
  notification.on('close', release).on('click', release).on('action', release).on('failed', release);
  return notification;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(url, init);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    // Server not reachable this tick (starting up, restarting, whatever) —
    // never let a network hiccup crash a poller or spam an error for
    // something that'll just resolve itself on the next tick a minute later.
    return null;
  }
}
