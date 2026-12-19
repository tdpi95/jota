// The alert store (milestone 42): `<JOTA_HOME>/alerts.json`. Per install,
// never in a workspace: what was sent, what's waiting in the outbox, journal
// snoozes. Losing it only means an old alert link stops working.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getJotaHome } from '../jotaHome.js';

export type AlertKind = 'journal' | 'task' | 'tasks' | 'sync-conflict' | 'test';

export interface AlertTaskRef {
  projectSlug: string;
  taskId: string;
  text: string;
  projectName: string;
}

export interface AlertRecord {
  id: string;
  /** Increases by one per alert; the in-app feed pages on it. */
  seq: number;
  kind: AlertKind;
  workspaceId: string | null;
  /** ISO8601 UTC. */
  createdAt: string;
  /** Rendered once, in the UI language at the time. */
  title: string;
  lines: string[];
  /** journal: the day it's about (YYYY-MM-DD, alert zone). */
  date?: string;
  /** task: the one task; tasks: the ones in the summary. */
  tasks?: AlertTaskRef[];
  /**
   * bot: the bot has it. pending: in the outbox. in-app: no bot for it, so
   * only an open jota window shows it. failed: the bot refused it for good.
   * dropped: sat in the outbox until it no longer mattered.
   */
  delivery: 'bot' | 'pending' | 'in-app' | 'failed' | 'dropped';
  deliveryError?: string | null;
  /** Telegram: the message, so its buttons can be taken away once used. */
  telegramMessageId?: number | null;
  resolved?: { action: 'snoozed' | 'done'; at: string; until?: string } | null;
}

export interface AlertStoreData {
  seq: number;
  alerts: AlertRecord[];
  outbox: { ids: string[]; failures: number; nextAttemptAt: string | null };
  /** Daily journal reminder snoozed until `until` (YYYY-MM-DDTHH:MM) on `date`. */
  journalSnoozes: Record<string, { date: string; until: string }>;
  /** Alerts off for a workspace: reminders this install showed in-app
   * without consuming them, `workspace:task:remind` → ISO time shown. */
  seenInApp: Record<string, string>;
}

const KEEP_ALERTS = 300;
const KEEP_MS = 14 * 24 * 60 * 60_000;

function emptyStore(): AlertStoreData {
  return { seq: 0, alerts: [], outbox: { ids: [], failures: 0, nextAttemptAt: null }, journalSnoozes: {}, seenInApp: {} };
}

export function alertStorePath(homeDir?: string): string {
  return path.join(getJotaHome(homeDir), 'alerts.json');
}

export function readAlertStore(homeDir?: string): AlertStoreData {
  try {
    const parsed = JSON.parse(fs.readFileSync(alertStorePath(homeDir), 'utf8')) as Partial<AlertStoreData>;
    const empty = emptyStore();
    return {
      seq: typeof parsed.seq === 'number' ? parsed.seq : 0,
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
      outbox: parsed.outbox && Array.isArray(parsed.outbox.ids) ? parsed.outbox : empty.outbox,
      journalSnoozes: parsed.journalSnoozes ?? {},
      seenInApp: parsed.seenInApp ?? {},
    };
  } catch {
    return emptyStore();
  }
}

export function writeAlertStore(data: AlertStoreData, homeDir?: string, nowMs = Date.now()): void {
  const cutoff = nowMs - KEEP_MS;
  const pending = new Set(data.outbox.ids);
  data.alerts = data.alerts.filter((a) => pending.has(a.id) || Date.parse(a.createdAt) >= cutoff).slice(-KEEP_ALERTS);
  for (const [key, at] of Object.entries(data.seenInApp)) if (Date.parse(at) < cutoff) delete data.seenInApp[key];
  const file = alertStorePath(homeDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Unguessable: an alert link is what opens the alert bar's Snooze/Done. */
export function newAlertId(): string {
  return crypto.randomBytes(9).toString('base64url');
}
