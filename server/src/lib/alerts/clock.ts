// Local wall-clock time for alerts (milestone 42, PLAN.md "Alerts").
//
// Reverses the old "the server never decides local time" rule, because the
// server now sends the alerts. Local mode uses the OS's time zone (what
// Electron effectively did); server mode uses the `timeZone` preference,
// default `TZ`, else UTC. `@remind(YYYY-MM-DDTHH:MM)` and `reminderTime`
// stay zone-less on disk and are read in that zone.

import { getJotaMode } from '../jotaHome.js';
import { readRegistry } from '../workspaces.js';

export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The OS's zone as Node sees it (honors `TZ`). */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The zone alerts are computed in. */
export function getAlertTimeZone(homeDir?: string): string {
  if (getJotaMode() === 'local') return systemTimeZone();
  const preferred = readRegistry(homeDir).timeZone;
  if (isValidTimeZone(preferred)) return preferred;
  return isValidTimeZone(process.env.TZ) ? process.env.TZ : 'UTC';
}

export interface ZonedNow {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24h */
  time: string;
  /** YYYY-MM-DDTHH:MM, the `@remind(...)` format */
  dateTime: string;
}

/** Wall-clock date/time of `at` in `zone`. */
export function zonedNow(zone: string, at: Date = new Date()): ZonedNow {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  return { date, time, dateTime: `${date}T${time}` };
}
