// Alerts (milestone 42, PLAN.md "Alerts"): the once-a-minute scheduler for
// the daily journal reminder, task reminders and sync conflicts, plus the
// alert records, the outbox, and the Snooze/Done actions shared by the
// Telegram buttons and the alert bar.
//
// Same rules as before: the daily journal reminder fires once a day at or
// after `reminderTime` if today's entry is still empty; a task's one-shot
// `@remind(...)` is removed before its alert goes out, so it fires once;
// more than 3 task reminders in one tick collapse into a summary; an
// auto-sync run with new conflicts raises one alert. What changed is that
// the server decides the local time (lib/alerts/clock.ts) and the alerts go
// to a chat bot, or to an open jota window when there is none.

import fs from 'node:fs';

import { userKey } from '../lib/context.js';
import { forEachUser } from '../lib/users.js';
import { callBot, sendBotMessage, BotApiError, type AlertButton, type BotMessage } from '../lib/alerts/bots.js';
import { getAlertTimeZone, isValidTimeZone, systemTimeZone, zonedNow, type ZonedNow } from '../lib/alerts/clock.js';
import { alertStrings } from '../lib/alerts/strings.js';
import {
  newAlertId,
  readAlertStore,
  writeAlertStore,
  type AlertKind,
  type AlertRecord,
  type AlertStoreData,
  type AlertTaskRef,
} from '../lib/alerts/store.js';
import { HttpError } from '../lib/httpError.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import { getJotaMode, getPort, getPublicUrl } from '../lib/jotaHome.js';
import { readRegistry, writeRegistry, type AlertBotConfig, type WorkspaceEntry } from '../lib/workspaces.js';
import { onAutoSyncRun } from './autoSync.js';
import { getJournalEntry } from './journal.js';
import { listDueReminders, markTaskReminderFired, readTaskStatus, updateTask } from './tasks.js';
import { getActiveWorkspace, getLanguagePreference, listWorkspaces, markReminderFiredFor } from './workspaces.js';

export class AlertServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'AlertServiceError';
  }
}

const TICK_MS = 60_000;
export const SNOOZE_MINUTES = 10;
/** More task reminders than this in one tick become one summary alert. */
const MAX_TASK_ALERTS_PER_TICK = 3;
const DEFAULT_REMINDER_TIME = '20:00';
/** Outbox retry backoff: 1, 2, 4 … minutes, capped. */
const MAX_RETRY_MINUTES = 30;
/** Lines listed in a summary before "…and N more". */
const SUMMARY_LINES = 10;
const ORIGIN = 'reminder';

// Every read-modify-write of alerts.json goes through this, one at a time:
// a tick can wait on the network for seconds, and a Snooze that lands
// meanwhile must not be overwritten by the tick's older copy.
// One queue per user, so one person's slow bot never holds up another's.
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(fn: () => Promise<T>, homeDir?: string): Promise<T> {
  const key = userKey(homeDir);
  const run = (queues.get(key) ?? Promise.resolve()).then(fn);
  queues.set(key, run.catch(() => undefined));
  return run;
}

// --- Settings ---

function botOf(homeDir?: string): AlertBotConfig | null {
  return readRegistry(homeDir).alertBot ?? null;
}

function pairedBot(homeDir?: string): (AlertBotConfig & { chatId: string }) | null {
  const bot = botOf(homeDir);
  return bot?.chatId ? (bot as AlertBotConfig & { chatId: string }) : null;
}

function syncConfigured(entry: WorkspaceEntry): boolean {
  return entry.sync !== undefined && entry.sync.provider !== 'none';
}

/** Whether this install sends a workspace's alerts and consumes its
 * reminders (see `WorkspaceEntry.alertsEnabled`). */
export function alertsEnabledFor(entry: WorkspaceEntry): boolean {
  if (typeof entry.alertsEnabled === 'boolean') return entry.alertsEnabled;
  return getJotaMode() === 'server' ? true : !syncConfigured(entry);
}

export interface WorkspaceAlertSettings {
  enabled: boolean;
  /** True while it's still the mode-dependent default. */
  isDefault: boolean;
  syncConfigured: boolean;
}

function activeOrThrow(homeDir?: string): WorkspaceEntry {
  const active = getActiveWorkspace(homeDir);
  if (!active) throw new AlertServiceError('no active workspace', 409);
  return active;
}

/** `GET /api/alerts/workspace`. */
export function getWorkspaceAlertSettings(homeDir?: string): WorkspaceAlertSettings {
  const entry = activeOrThrow(homeDir);
  return { enabled: alertsEnabledFor(entry), isDefault: typeof entry.alertsEnabled !== 'boolean', syncConfigured: syncConfigured(entry) };
}

/** `PUT /api/alerts/workspace`. */
export function setWorkspaceAlertsEnabled(enabled: unknown, homeDir?: string): WorkspaceAlertSettings {
  if (typeof enabled !== 'boolean') throw new AlertServiceError('enabled (boolean) is required', 400);
  const active = activeOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === active.id);
  if (!entry) throw new AlertServiceError('no active workspace', 409);
  entry.alertsEnabled = enabled;
  writeRegistry(registry, homeDir);
  return getWorkspaceAlertSettings(homeDir);
}

export interface TimeZoneSettings {
  /** The zone alerts use right now. */
  timeZone: string;
  /** Local mode: always the OS's zone, not editable. */
  editable: boolean;
  /** Server mode: what Settings saved, or null (then `TZ`, else UTC). */
  configured: string | null;
  systemTimeZone: string;
}

/** `GET /api/preferences/time-zone`. */
export function getTimeZoneSettings(homeDir?: string): TimeZoneSettings {
  const configured = readRegistry(homeDir).timeZone;
  return {
    timeZone: getAlertTimeZone(homeDir),
    editable: getJotaMode() === 'server',
    configured: isValidTimeZone(configured) ? configured : null,
    systemTimeZone: systemTimeZone(),
  };
}

/** `PUT /api/preferences/time-zone`; `null` goes back to `TZ`/UTC. */
export function setTimeZone(zone: unknown, homeDir?: string): TimeZoneSettings {
  if (getJotaMode() !== 'server') throw new AlertServiceError("in local mode alerts follow this computer's time zone", 409);
  if (zone !== null && !isValidTimeZone(zone)) throw new AlertServiceError('timeZone must be an IANA time zone name, like Asia/Ho_Chi_Minh', 400);
  const registry = readRegistry(homeDir);
  if (zone === null) delete registry.timeZone;
  else registry.timeZone = zone as string;
  writeRegistry(registry, homeDir);
  return getTimeZoneSettings(homeDir);
}

// --- Links ---

let listeningPort: number | null = null;

/** The server's real port, for alert links (it can differ from `getPort()`
 * when started on port 0). Set by `startServer`. */
export function setAlertLinkPort(port: number): void {
  listeningPort = port;
}

/** Where alert links point: `JOTA_PUBLIC_URL` when set, else this machine. */
export function alertLinkBase(): string {
  return getPublicUrl() ?? `http://localhost:${listeningPort ?? getPort()}`;
}

export function alertLink(id: string): string {
  return `${alertLinkBase()}/a/${id}`;
}

/** The in-app page an alert opens on. */
export function alertTargetPath(alert: AlertRecord): string {
  switch (alert.kind) {
    case 'journal':
      return alert.date ? `/journal/${alert.date.slice(0, 4)}/${alert.date}` : '/journal';
    case 'task': {
      const task = alert.tasks?.[0];
      return task ? `/projects/${encodeURIComponent(task.projectSlug)}?task=${encodeURIComponent(task.taskId)}` : '/';
    }
    case 'sync-conflict':
    case 'test':
      return '/settings';
    default:
      return '/';
  }
}

function canSnooze(alert: AlertRecord): boolean {
  return (alert.kind === 'task' || alert.kind === 'journal') && !alert.resolved;
}

function canDone(alert: AlertRecord): boolean {
  return alert.kind === 'task' && !alert.resolved;
}

// --- Rendering ---

function botMessageOf(alert: AlertRecord, homeDir?: string): BotMessage {
  const strings = alertStrings(getLanguagePreference(homeDir));
  const link = alertLink(alert.id);
  const buttons: AlertButton[] = [];
  if (canSnooze(alert)) buttons.push({ text: strings.snooze, callback: `s:${alert.id}` });
  if (canDone(alert)) buttons.push({ text: strings.done, callback: `d:${alert.id}` });
  buttons.push({ text: strings.open, url: link });
  return { title: alert.title, lines: alert.lines, link, buttons };
}

function summaryMessage(alerts: AlertRecord[], homeDir?: string): BotMessage {
  const strings = alertStrings(getLanguagePreference(homeDir));
  const lines = alerts.slice(0, SUMMARY_LINES).map((a) => `• ${a.title}${a.lines[0] ? ` (${a.lines[0]})` : ''}`);
  if (alerts.length > SUMMARY_LINES) lines.push(strings.andMore(alerts.length - SUMMARY_LINES));
  const link = `${alertLinkBase()}/`;
  return { title: strings.offlineSummaryTitle, lines, link, buttons: [{ text: strings.open, url: link }] };
}

// --- Creating and delivering ---

function createRecord(
  store: AlertStoreData,
  fields: Pick<AlertRecord, 'kind' | 'workspaceId' | 'title' | 'lines'> & Partial<AlertRecord>,
): AlertRecord {
  store.seq += 1;
  const record: AlertRecord = {
    id: newAlertId(),
    seq: store.seq,
    createdAt: new Date().toISOString(),
    delivery: 'in-app',
    deliveryError: null,
    telegramMessageId: null,
    resolved: null,
    ...fields,
  };
  store.alerts.push(record);
  return record;
}

function workspaceById(id: string | null, homeDir?: string): WorkspaceEntry | null {
  if (!id) return null;
  return listWorkspaces(homeDir).find((w) => w.id === id) ?? null;
}

/** Whether this alert goes to the bot: a bot is paired and (for a
 * workspace's alert) this install has alerts on for that workspace. */
function goesToBot(alert: AlertRecord, homeDir?: string): boolean {
  if (!pairedBot(homeDir)) return false;
  if (alert.workspaceId === null) return true;
  const ws = workspaceById(alert.workspaceId, homeDir);
  return ws !== null && alertsEnabledFor(ws);
}

function scheduleRetry(store: AlertStoreData, nowMs: number): void {
  store.outbox.failures += 1;
  const minutes = Math.min(2 ** (store.outbox.failures - 1), MAX_RETRY_MINUTES);
  store.outbox.nextAttemptAt = new Date(nowMs + minutes * 60_000).toISOString();
}

/**
 * Sends new alerts to the bot, or files them as in-app only. While the
 * outbox holds anything, new alerts queue behind it, so the retry sends
 * them together as one summary.
 */
async function deliver(store: AlertStoreData, alerts: AlertRecord[], homeDir?: string, nowMs = Date.now()): Promise<void> {
  for (const alert of alerts) {
    if (!goesToBot(alert, homeDir)) {
      alert.delivery = 'in-app';
      continue;
    }
    if (store.outbox.ids.length > 0) {
      alert.delivery = 'pending';
      store.outbox.ids.push(alert.id);
      continue;
    }
    const bot = pairedBot(homeDir)!;
    try {
      alert.telegramMessageId = await sendBotMessage(bot.channel, bot.token, bot.chatId, botMessageOf(alert, homeDir));
      alert.delivery = 'bot';
      alert.deliveryError = null;
    } catch (err) {
      const e = err as BotApiError;
      alert.deliveryError = e.message;
      if (e instanceof BotApiError && !e.retryable) {
        alert.delivery = 'failed';
        console.error(`[alerts] the bot refused an alert: ${e.message}`);
      } else {
        alert.delivery = 'pending';
        store.outbox.ids.push(alert.id);
        store.outbox.failures = 0;
        scheduleRetry(store, nowMs);
        console.error(`[alerts] couldn't reach the bot, alert queued: ${e.message}`);
      }
    }
  }
}

/** Whether an alert waiting in the outbox is still worth sending. */
function stillMatters(alert: AlertRecord, now: ZonedNow, homeDir?: string): boolean {
  if (alert.resolved) return false;
  const ws = workspaceById(alert.workspaceId, homeDir);
  switch (alert.kind) {
    case 'journal': {
      if (!ws || alert.date !== now.date) return false;
      try {
        return getJournalEntry(ws.path, now.date.slice(0, 4), now.date).body.trim() === '';
      } catch {
        return false;
      }
    }
    case 'task':
    case 'tasks':
      if (!ws) return false;
      return (alert.tasks ?? []).some((t) => {
        const status = readTaskStatus(ws.path, t.projectSlug, t.taskId);
        return status !== null && status !== 'done';
      });
    case 'sync-conflict':
      return ws !== null;
    default:
      return false;
  }
}

/** Retries the outbox once its backoff has passed. One alert left goes as
 * itself; several go as one "While you were offline" summary. */
export function flushOutbox(homeDir?: string, at: Date = new Date()): Promise<void> {
  return exclusive(() => flushOutboxNow(homeDir, at), homeDir);
}

async function flushOutboxNow(homeDir?: string, at: Date = new Date()): Promise<void> {
  const store = readAlertStore(homeDir);
  const { outbox } = store;
  if (outbox.ids.length === 0) return;
  if (outbox.nextAttemptAt && Date.parse(outbox.nextAttemptAt) > at.getTime()) return;

  const now = zonedNow(getAlertTimeZone(homeDir), at);
  const byId = new Map(store.alerts.map((a) => [a.id, a]));
  const waiting = outbox.ids.map((id) => byId.get(id)).filter((a): a is AlertRecord => a !== undefined);
  const send: AlertRecord[] = [];
  for (const alert of waiting) {
    if (stillMatters(alert, now, homeDir)) send.push(alert);
    else alert.delivery = 'dropped';
  }
  const bot = pairedBot(homeDir);
  if (send.length === 0 || !bot) {
    for (const alert of send) alert.delivery = 'in-app';
    store.outbox = { ids: [], failures: 0, nextAttemptAt: null };
    writeAlertStore(store, homeDir, at.getTime());
    return;
  }

  try {
    const message = send.length === 1 ? botMessageOf(send[0], homeDir) : summaryMessage(send, homeDir);
    const messageId = await sendBotMessage(bot.channel, bot.token, bot.chatId, message);
    for (const alert of send) {
      alert.delivery = 'bot';
      alert.deliveryError = null;
    }
    if (send.length === 1) send[0].telegramMessageId = messageId;
    store.outbox = { ids: [], failures: 0, nextAttemptAt: null };
  } catch (err) {
    const e = err as BotApiError;
    if (e instanceof BotApiError && !e.retryable) {
      for (const alert of send) {
        alert.delivery = 'failed';
        alert.deliveryError = e.message;
      }
      store.outbox = { ids: [], failures: 0, nextAttemptAt: null };
    } else {
      for (const alert of send) alert.deliveryError = e.message;
      store.outbox.ids = send.map((a) => a.id);
      scheduleRetry(store, at.getTime());
    }
    console.error(`[alerts] outbox retry failed: ${e.message}`);
  }
  writeAlertStore(store, homeDir, at.getTime());
}

// --- The tick ---

function taskRefOf(task: { projectSlug: string; id: string; text: string; projectName: string }): AlertTaskRef {
  return { projectSlug: task.projectSlug, taskId: task.id, text: task.text, projectName: task.projectName };
}

function taskAlerts(store: AlertStoreData, ws: WorkspaceEntry, now: ZonedNow, homeDir?: string): AlertRecord[] {
  const consume = alertsEnabledFor(ws);
  const fired: AlertTaskRef[] = [];
  const fireTimes: string[] = [];
  for (const task of listDueReminders(ws.path, now.dateTime)) {
    if (!task.remind) continue;
    if (consume) {
      // Removed from the file first, and only a successful removal fires:
      // that's what stops a second fire next tick, and what keeps a reminder
      // that was rescheduled since the index was read.
      if (!markTaskReminderFired(ws.path, task.projectSlug, task.id, task.remind, ORIGIN)) continue;
    } else {
      // Alerts off here: another install (the server) sends and consumes
      // it. Show it in-app once, without touching the vault.
      const key = `${ws.id}:${task.id}:${task.remind}`;
      if (store.seenInApp[key]) continue;
      store.seenInApp[key] = new Date().toISOString();
    }
    fired.push(taskRefOf(task));
    fireTimes.push(task.remind.slice(11));
  }
  if (fired.length === 0) return [];
  const strings = alertStrings(getLanguagePreference(homeDir));
  if (fired.length > MAX_TASK_ALERTS_PER_TICK) {
    const lines = fired.slice(0, SUMMARY_LINES).map((t) => `• ${t.text} (${t.projectName})`);
    if (fired.length > SUMMARY_LINES) lines.push(strings.andMore(fired.length - SUMMARY_LINES));
    return [createRecord(store, { kind: 'tasks', workspaceId: ws.id, title: strings.tasksSummaryTitle(fired.length), lines, tasks: fired })];
  }
  return fired.map((t, i) =>
    createRecord(store, { kind: 'task', workspaceId: ws.id, title: t.text, lines: [`${t.projectName} · ${fireTimes[i]}`], tasks: [t] }),
  );
}

function journalAlert(store: AlertStoreData, ws: WorkspaceEntry, now: ZonedNow, homeDir?: string): AlertRecord | null {
  const reminderTime = ws.reminderTime === undefined ? DEFAULT_REMINDER_TIME : ws.reminderTime;
  if (reminderTime === null) return null;
  // ">=", not "===": a laptop asleep through the time still gets reminded
  // once it wakes, the same day.
  if (now.time < reminderTime) return null;

  const snooze = store.journalSnoozes[ws.id];
  const snoozedToday = snooze !== undefined && snooze.date === now.date;
  if (snoozedToday) {
    if (now.dateTime < snooze.until) return null;
  } else if (ws.lastReminderFiredDate === now.date) {
    return null;
  }

  let body: string;
  try {
    body = getJournalEntry(ws.path, now.date.slice(0, 4), now.date).body;
  } catch {
    return null; // couldn't check: try again next tick rather than fire blind
  }
  if (snooze && !snoozedToday) delete store.journalSnoozes[ws.id];
  if (body.trim() !== '') {
    if (snoozedToday) delete store.journalSnoozes[ws.id];
    return null; // already journaled today: a smart no-op, not a nag
  }

  // Recorded on an actual fire only, so a skipped tick keeps re-checking.
  markReminderFiredFor(ws.id, now.date, homeDir);
  delete store.journalSnoozes[ws.id];
  const strings = alertStrings(getLanguagePreference(homeDir));
  return createRecord(store, { kind: 'journal', workspaceId: ws.id, title: strings.journalTitle, lines: [strings.journalBody], date: now.date });
}

/** One scheduler tick over every registered workspace whose folder exists. */
export function runAlertTick(homeDir?: string, at: Date = new Date()): Promise<AlertRecord[]> {
  return exclusive(() => runAlertTickNow(homeDir, at), homeDir);
}

async function runAlertTickNow(homeDir: string | undefined, at: Date): Promise<AlertRecord[]> {
  const now = zonedNow(getAlertTimeZone(homeDir), at);
  const store = readAlertStore(homeDir);
  const created: AlertRecord[] = [];
  for (const ws of listWorkspaces(homeDir)) {
    if (!fs.existsSync(ws.path)) continue;
    try {
      // The due-reminder query reads the index; an inactive workspace's
      // index may be behind its files (an agent, a sync, a hand edit).
      reconcileWorkspace(ws.path);
      created.push(...taskAlerts(store, ws, now, homeDir));
      const journal = journalAlert(store, ws, now, homeDir);
      if (journal) created.push(journal);
    } catch (err) {
      console.error(`[alerts] check failed for ${ws.name}: ${(err as Error).message}`);
    }
  }
  await deliver(store, created, homeDir, at.getTime());
  writeAlertStore(store, homeDir, at.getTime());
  await flushOutboxNow(homeDir, at);
  return created;
}

/** An auto-sync run found conflicts it hadn't reported yet. */
export function raiseSyncConflictAlert(workspace: WorkspaceEntry, newConflicts: string[], homeDir?: string): Promise<AlertRecord | null> {
  if (newConflicts.length === 0) return Promise.resolve(null);
  return exclusive(async () => {
  const strings = alertStrings(getLanguagePreference(homeDir));
  const store = readAlertStore(homeDir);
  const body = newConflicts.length === 1 ? strings.syncConflictOne(newConflicts[0]) : strings.syncConflictMany(newConflicts.length);
  const record = createRecord(store, { kind: 'sync-conflict', workspaceId: workspace.id, title: strings.syncConflictTitle, lines: [body] });
  await deliver(store, [record], homeDir);
  writeAlertStore(store, homeDir);
  return record;
  }, homeDir);
}

/** `POST /api/alerts/test`: straight to the bot, never queued, so Settings
 * can show whether it worked. */
export function sendTestAlert(homeDir?: string): Promise<AlertRecord> {
  return exclusive(() => sendTestAlertNow(homeDir), homeDir);
}

async function sendTestAlertNow(homeDir?: string): Promise<AlertRecord> {
  const bot = pairedBot(homeDir);
  if (!bot) throw new AlertServiceError('no bot is paired yet', 409);
  const strings = alertStrings(getLanguagePreference(homeDir));
  const store = readAlertStore(homeDir);
  const record = createRecord(store, { kind: 'test', workspaceId: null, title: strings.testTitle, lines: [strings.testBody] });
  try {
    record.telegramMessageId = await sendBotMessage(bot.channel, bot.token, bot.chatId, botMessageOf(record, homeDir));
    record.delivery = 'bot';
  } catch (err) {
    record.delivery = 'failed';
    record.deliveryError = (err as Error).message;
  }
  writeAlertStore(store, homeDir);
  if (record.delivery !== 'bot') throw new AlertServiceError(`the test alert didn't go through: ${record.deliveryError}`, 502);
  return record;
}

// --- Reading ---

export interface AlertView {
  id: string;
  seq: number;
  kind: AlertKind;
  title: string;
  lines: string[];
  createdAt: string;
  workspaceId: string | null;
  workspaceName: string | null;
  targetPath: string;
  /** Show it as a browser/desktop notification: the bot didn't get it. */
  inApp: boolean;
  delivery: AlertRecord['delivery'];
  canSnooze: boolean;
  canDone: boolean;
  resolved: AlertRecord['resolved'];
}

function viewOf(alert: AlertRecord, homeDir?: string): AlertView {
  return {
    id: alert.id,
    seq: alert.seq,
    kind: alert.kind,
    title: alert.title,
    lines: alert.lines,
    createdAt: alert.createdAt,
    workspaceId: alert.workspaceId,
    workspaceName: workspaceById(alert.workspaceId, homeDir)?.name ?? null,
    targetPath: alertTargetPath(alert),
    inApp: alert.delivery !== 'bot' && alert.kind !== 'test',
    delivery: alert.delivery,
    canSnooze: canSnooze(alert),
    canDone: canDone(alert),
    resolved: alert.resolved ?? null,
  };
}

/** `GET /api/alerts/:id` — what an alert link opens. */
export function getAlert(id: string, homeDir?: string): AlertView {
  const alert = readAlertStore(homeDir).alerts.find((a) => a.id === id);
  if (!alert) throw new AlertServiceError('this alert has expired or never existed', 404);
  return viewOf(alert, homeDir);
}

/** `GET /api/alerts/feed?after=` — alerts newer than `after`, for the open
 * window's in-app notifications. */
export function listAlertFeed(after: unknown, homeDir?: string): { alerts: AlertView[]; latestSeq: number } {
  const store = readAlertStore(homeDir);
  const since = typeof after === 'string' && /^\d+$/.test(after) ? Number(after) : 0;
  const alerts = store.alerts.filter((a) => a.seq > since).slice(-50).map((a) => viewOf(a, homeDir));
  return { alerts, latestSeq: store.seq };
}

// --- Actions ---

/** Takes the used Snooze/Done buttons off the Telegram message. */
async function clearTelegramButtons(alert: AlertRecord, homeDir?: string): Promise<void> {
  const bot = pairedBot(homeDir);
  if (!bot || bot.channel !== 'telegram' || !alert.telegramMessageId) return;
  const strings = alertStrings(getLanguagePreference(homeDir));
  const link = alertLink(alert.id);
  const keep = botMessageOf({ ...alert, resolved: alert.resolved ?? { action: 'done', at: '' } }, homeDir).buttons;
  try {
    await callBot('telegram', bot.token, 'editMessageReplyMarkup', {
      chat_id: bot.chatId,
      message_id: alert.telegramMessageId,
      reply_markup: { inline_keyboard: keep.some((b) => 'url' in b) ? [[{ text: strings.open, url: link }]] : [] },
    });
  } catch (err) {
    // Telegram refuses the localhost "Open" button; drop all buttons then.
    try {
      await callBot('telegram', bot.token, 'editMessageReplyMarkup', {
        chat_id: bot.chatId,
        message_id: alert.telegramMessageId,
        reply_markup: { inline_keyboard: [] },
      });
    } catch {
      console.error(`[alerts] couldn't update the Telegram message: ${(err as Error).message}`);
    }
  }
}

function findForAction(store: AlertStoreData, id: string, homeDir?: string): { alert: AlertRecord; ws: WorkspaceEntry } {
  const alert = store.alerts.find((a) => a.id === id);
  if (!alert) throw new AlertServiceError('this alert has expired or never existed', 404);
  const ws = workspaceById(alert.workspaceId, homeDir);
  if (!ws) throw new AlertServiceError("this alert's workspace is no longer registered", 409);
  return { alert, ws };
}

/** Snooze 10 min: a task's `@remind` moves to ten minutes from now (alert
 * zone); the journal reminder comes back in ten minutes if still empty. */
export function snoozeAlert(id: string, homeDir?: string, at: Date = new Date()): Promise<AlertView & { until: string }> {
  return exclusive(() => snoozeAlertNow(id, homeDir, at), homeDir);
}

async function snoozeAlertNow(id: string, homeDir: string | undefined, at: Date): Promise<AlertView & { until: string }> {
  const store = readAlertStore(homeDir);
  const { alert, ws } = findForAction(store, id, homeDir);
  if (alert.resolved) return { ...viewOf(alert, homeDir), until: alert.resolved.until ?? '' };
  if (!canSnooze(alert)) throw new AlertServiceError("this alert can't be snoozed", 400);
  const later = zonedNow(getAlertTimeZone(homeDir), new Date(at.getTime() + SNOOZE_MINUTES * 60_000));
  if (alert.kind === 'task') {
    const task = alert.tasks![0];
    if (readTaskStatus(ws.path, task.projectSlug, task.taskId) === null) throw new AlertServiceError('this task no longer exists', 404);
    updateTask(ws.path, task.projectSlug, task.taskId, { remind: later.dateTime }, ORIGIN);
  } else {
    store.journalSnoozes[ws.id] = { date: alert.date ?? later.date, until: later.dateTime };
  }
  alert.resolved = { action: 'snoozed', at: at.toISOString(), until: later.time };
  writeAlertStore(store, homeDir);
  await clearTelegramButtons(alert, homeDir);
  return { ...viewOf(alert, homeDir), until: later.time };
}

/** Done: marks the task done (same status change as the board). */
export function completeAlert(id: string, homeDir?: string, at: Date = new Date()): Promise<AlertView> {
  return exclusive(() => completeAlertNow(id, homeDir, at), homeDir);
}

async function completeAlertNow(id: string, homeDir: string | undefined, at: Date): Promise<AlertView> {
  const store = readAlertStore(homeDir);
  const { alert, ws } = findForAction(store, id, homeDir);
  if (alert.resolved) return viewOf(alert, homeDir);
  if (!canDone(alert)) throw new AlertServiceError("this alert can't be marked done", 400);
  const task = alert.tasks![0];
  const status = readTaskStatus(ws.path, task.projectSlug, task.taskId);
  if (status === null) throw new AlertServiceError('this task no longer exists', 404);
  if (status !== 'done') updateTask(ws.path, task.projectSlug, task.taskId, { status: 'done' }, ORIGIN);
  alert.resolved = { action: 'done', at: at.toISOString() };
  writeAlertStore(store, homeDir);
  await clearTelegramButtons(alert, homeDir);
  return viewOf(alert, homeDir);
}

// --- Scheduler ---

const ticking = new Set<string>();

/** Starts the once-a-minute tick and the sync-conflict hook; returns a
 * function that stops both. */
export function startAlertScheduler(homeDir?: string): () => void {
  const unsubscribe = onAutoSyncRun((workspace, run, runHomeDir) => {
    if (run.newConflicts.length === 0) return;
    raiseSyncConflictAlert(workspace, run.newConflicts, runHomeDir ?? homeDir).catch((err) =>
      console.error('[alerts] sync-conflict alert failed:', (err as Error).message),
    );
  });
  const timer = setInterval(() => {
    void forEachUser('alerts', homeDir, async () => {
      const key = userKey(homeDir);
      if (ticking.has(key)) return;
      ticking.add(key);
      try {
        await runAlertTick(homeDir);
      } finally {
        ticking.delete(key);
      }
    });
  }, TICK_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    unsubscribe();
  };
}
