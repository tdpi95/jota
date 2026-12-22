// Calendar feeds (milestone 49, PLAN.md "Calendar feeds"): read-only events
// from secret iCalendar links. Each feed is fetched every 15 minutes into
// `.jota/cache/calendar/`, a cache that can be deleted at any time; events
// never become vault content.
//
// The link is a secret: anyone holding it can read the calendar. It is kept
// in the registry (owner-only file) under its own key, and never returned by
// an endpoint, logged, or put in an error message.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { guardedGet } from '../lib/netGuard.js';
import { getAlertTimeZone, zonedNow } from '../lib/alerts/clock.js';
import { addDays, isRealDate } from '../lib/every.js';
import { HttpError } from '../lib/httpError.js';
import { expandIcs, parseIcs, type IcsCalendar, type IcsOccurrence } from '../lib/ics.js';
import { forEachUser } from '../lib/users.js';
import { readRegistry, writeRegistry, type CalendarFeedConfig } from '../lib/workspaces.js';
import { getActiveWorkspaceOrThrow } from './workspaces.js';

const REFRESH_MS = 15 * 60_000;
const TICK_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_FEED_BYTES = 20 * 1024 * 1024;
const MAX_FEEDS = 20;
export const MAX_RANGE_DAYS = 92;
/** One call never returns more than this; `total` has the real number. */
export const MAX_EVENTS = 500;

export interface CalendarFeed {
  id: string;
  name: string;
  /** Host only: the full link is a secret. */
  host: string;
  /** ISO8601 of the last fetch that worked, or null. */
  fetchedAt: string | null;
  /** Why the last fetch failed; the previous events stay in use. */
  error: string | null;
}

export interface ScheduleEvent {
  calendar: string;
  title: string;
  location: string | null;
  allDay: boolean;
  start: string;
  end: string;
}

export interface Schedule {
  from: string;
  to: string;
  timeZone: string;
  events: ScheduleEvent[];
  total: number;
  /** Where events come from, and how fresh each is. */
  calendars: { name: string; fetchedAt: string | null; error: string | null }[];
}

interface FeedState {
  fetchedAt: string | null;
  error: string | null;
}

// --------------------------------------------------------------------- cache

const cacheDir = (workspacePath: string) => path.join(workspacePath, '.jota', 'cache', 'calendar');
const icsPath = (workspacePath: string, id: string) => path.join(cacheDir(workspacePath), `${id}.ics`);
const statePath = (workspacePath: string, id: string) => path.join(cacheDir(workspacePath), `${id}.json`);

function readState(workspacePath: string, id: string): FeedState {
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(workspacePath, id), 'utf8')) as Partial<FeedState>;
    return { fetchedAt: raw.fetchedAt ?? null, error: raw.error ?? null };
  } catch {
    return { fetchedAt: null, error: null };
  }
}

/** Renamed into place, so the MCP process never reads half a file. */
function writeCache(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

const parsed = new Map<string, { mtimeMs: number; calendar: IcsCalendar; ranges: Map<string, IcsOccurrence[]> }>();

function occurrences(file: string, from: string, to: string, zone: string): IcsOccurrence[] {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return []; // not fetched yet
  }
  let entry = parsed.get(file);
  if (!entry || entry.mtimeMs !== mtimeMs) {
    entry = { mtimeMs, calendar: parseIcs(fs.readFileSync(file, 'utf8')), ranges: new Map() };
    parsed.set(file, entry);
  }
  const key = `${from}|${to}|${zone}`;
  let events = entry.ranges.get(key);
  if (!events) {
    events = expandIcs(entry.calendar, from, to, zone);
    if (entry.ranges.size >= 24) entry.ranges.clear();
    entry.ranges.set(key, events);
  }
  return events;
}

// ------------------------------------------------------------------- reading

function feedsFor(workspacePath: string, homeDir?: string): CalendarFeedConfig[] {
  const registry = readRegistry(homeDir);
  const wanted = path.resolve(workspacePath);
  const entry = registry.workspaces.find((w) => path.resolve(w.path) === wanted);
  return (entry && registry.calendarFeeds?.[entry.id]) ?? [];
}

export interface ScheduleOptions {
  /** YYYY-MM-DD; defaults to today. */
  from?: string;
  /** YYYY-MM-DD, inclusive; defaults to `from`. */
  to?: string;
  /** For an assistant: events marked private in the calendar show as "Busy". */
  forAgent?: boolean;
  homeDir?: string;
}

/** Events between two days, from the cache: never waits on the network. */
export function getSchedule(workspacePath: string, opts: ScheduleOptions = {}): Schedule {
  const timeZone = getAlertTimeZone(opts.homeDir);
  const from = opts.from ?? zonedNow(timeZone).date;
  const to = opts.to ?? from;
  for (const date of [from, to]) {
    if (!isRealDate(date)) throw new HttpError(`invalid date "${date}", expected YYYY-MM-DD`, 400);
  }
  if (to < from) throw new HttpError('`to` must not be before `from`', 400);
  if (to > addDays(from, MAX_RANGE_DAYS - 1)) throw new HttpError(`at most ${MAX_RANGE_DAYS} days at a time`, 400);

  const events: ScheduleEvent[] = [];
  const calendars: Schedule['calendars'] = [];
  for (const feed of feedsFor(workspacePath, opts.homeDir)) {
    let { fetchedAt, error } = readState(workspacePath, feed.id);
    try {
      for (const { isPrivate, ...event } of occurrences(icsPath(workspacePath, feed.id), from, to, timeZone)) {
        const hide = opts.forAgent && isPrivate;
        events.push({ calendar: feed.name, ...event, ...(hide ? { title: 'Busy', location: null } : {}) });
      }
    } catch {
      error = 'the saved calendar could not be read';
      fetchedAt = null;
    }
    calendars.push({ name: feed.name, fetchedAt, error });
  }
  // All-day events first within a day: "2026-12-22" sorts before "2026-12-22T…".
  events.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.title.localeCompare(b.title));
  return { from, to, timeZone, events: events.slice(0, MAX_EVENTS), total: events.length, calendars };
}

// ------------------------------------------------------------------ settings

function toFeed(workspacePath: string, feed: CalendarFeedConfig): CalendarFeed {
  return { id: feed.id, name: feed.name, host: new URL(feed.url).host, ...readState(workspacePath, feed.id) };
}

export function listCalendarFeeds(homeDir?: string): CalendarFeed[] {
  const { path: workspacePath } = getActiveWorkspaceOrThrow(homeDir);
  return feedsFor(workspacePath, homeDir).map((feed) => toFeed(workspacePath, feed));
}

/** `webcal://` is how calendar apps write an https link to subscribe to. */
function normalizeUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/^webcals?:\/\//i, 'https://') : '';
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch {
    /* reported below, without echoing the link */
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    throw new HttpError('enter the calendar\'s iCal link, starting with https:// or webcal://', 400);
  }
  return url.href;
}

/** Adds a feed to the open workspace. It's fetched first, and only saved if
 * the link really is a calendar. */
export async function addCalendarFeed(input: { url?: unknown; name?: unknown }, homeDir?: string): Promise<CalendarFeed> {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  const url = normalizeUrl(input.url);
  const existing = feedsFor(workspace.path, homeDir);
  if (existing.some((f) => f.url === url)) throw new HttpError('this calendar is already added', 409);
  if (existing.length >= MAX_FEEDS) throw new HttpError(`at most ${MAX_FEEDS} calendars per workspace`, 400);

  let ics: string;
  try {
    ics = await fetchFeed(url);
  } catch (err) {
    throw new HttpError((err as Error).message, 422);
  }
  const ownName = /^X-WR-CALNAME(?:;[^:\r\n]*)?:(.+)$/im.exec(ics)?.[1].replace(/\\([,;\\])/g, '$1').trim();
  const name = (typeof input.name === 'string' && input.name.trim()) || ownName || new URL(url).host;
  const feed: CalendarFeedConfig = { id: crypto.randomBytes(6).toString('hex'), name: name.slice(0, 80), url };
  writeCache(icsPath(workspace.path, feed.id), ics);
  writeCache(statePath(workspace.path, feed.id), JSON.stringify({ fetchedAt: new Date().toISOString(), error: null }));
  lastTry.set(feed.id, Date.now());

  const registry = readRegistry(homeDir); // re-read: the fetch took a while
  registry.calendarFeeds = { ...registry.calendarFeeds, [workspace.id]: [...(registry.calendarFeeds?.[workspace.id] ?? []), feed] };
  writeRegistry(registry, homeDir);
  return toFeed(workspace.path, feed);
}

export function removeCalendarFeed(id: string, homeDir?: string): void {
  const workspace = getActiveWorkspaceOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const feeds = registry.calendarFeeds?.[workspace.id] ?? [];
  if (!feeds.some((f) => f.id === id)) throw new HttpError('no such calendar', 404);
  registry.calendarFeeds = { ...registry.calendarFeeds, [workspace.id]: feeds.filter((f) => f.id !== id) };
  writeRegistry(registry, homeDir);
  for (const file of [icsPath(workspace.path, id), statePath(workspace.path, id)]) {
    parsed.delete(file);
    fs.rmSync(file, { force: true });
  }
}

// ------------------------------------------------------------------ fetching

/** Its errors are shown to the user, so none of them carries the link. */
async function fetchFeed(url: string): Promise<string> {
  let body: string;
  try {
    const response = await guardedGet(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'text/calendar, */*;q=0.1' } });
    const status = response.statusCode ?? 0;
    if (status < 200 || status > 299) {
      response.destroy();
      throw new HttpError(`the calendar's server answered ${status}`, 422);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      if (size > MAX_FEED_BYTES) throw new HttpError('the calendar is too large', 422);
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks).toString('utf8');
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError("could not reach the calendar's server", 422);
  }
  try {
    parseIcs(body);
  } catch {
    throw new HttpError('that link is not an iCal calendar', 422);
  }
  return body;
}

const lastTry = new Map<string, number>();

async function refreshFeed(workspacePath: string, feed: CalendarFeedConfig): Promise<void> {
  lastTry.set(feed.id, Date.now());
  const state = readState(workspacePath, feed.id);
  try {
    const ics = await fetchFeed(feed.url);
    writeCache(icsPath(workspacePath, feed.id), ics);
    writeCache(statePath(workspacePath, feed.id), JSON.stringify({ fetchedAt: new Date().toISOString(), error: null }));
  } catch (err) {
    // Offline is normal: keep the last events and say so in Settings.
    const error = err instanceof HttpError ? err.message : 'could not save the calendar';
    writeCache(statePath(workspacePath, feed.id), JSON.stringify({ ...state, error }));
  }
}

/** "Refresh now" in Settings. */
export async function refreshActiveFeeds(homeDir?: string): Promise<CalendarFeed[]> {
  const { path: workspacePath } = getActiveWorkspaceOrThrow(homeDir);
  await Promise.all(feedsFor(workspacePath, homeDir).map((feed) => refreshFeed(workspacePath, feed)));
  return listCalendarFeeds(homeDir);
}

/** Refreshes every registered workspace's feeds not tried for 15 minutes:
 * an assistant may ask about a workspace the app doesn't have open. */
export async function refreshDueFeeds(homeDir?: string, now = Date.now()): Promise<void> {
  const registry = readRegistry(homeDir);
  const due = registry.workspaces
    .filter((w) => fs.existsSync(w.path))
    .flatMap((w) => (registry.calendarFeeds?.[w.id] ?? []).map((feed) => ({ workspacePath: w.path, feed })))
    .filter(({ feed }) => now - (lastTry.get(feed.id) ?? 0) >= REFRESH_MS);
  await Promise.all(due.map(({ workspacePath, feed }) => refreshFeed(workspacePath, feed)));
}

/** Refreshes at start and then as each feed falls due. A minute tick rather
 * than a 15-minute timer, so a laptop waking up catches up at once. */
export function startCalendarScheduler(homeDir?: string): () => void {
  const tick = () => {
    void forEachUser('calendar', homeDir, () => refreshDueFeeds(homeDir));
  };
  tick();
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
