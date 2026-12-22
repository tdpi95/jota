// Reading iCalendar feeds (milestone 49, PLAN.md "Calendar feeds"): parses an
// .ics text and expands its events, recurring ones included, over a range.
// ical.js does the parsing and the RRULE stepping; time zones are resolved
// here with Intl, because many feeds name an IANA zone without defining it
// (ical.js alone would then read the time as zone-less).

import ICAL from 'ical.js';

export interface IcsOccurrence {
  title: string;
  location: string | null;
  allDay: boolean;
  /** `YYYY-MM-DDTHH:MM` in the display zone; `YYYY-MM-DD` when all-day. */
  start: string;
  /** Same format. For an all-day event, its last day (inclusive). */
  end: string;
  /** CLASS:PRIVATE or CONFIDENTIAL: agents only see it as busy time. */
  isPrivate: boolean;
}

const DAY_MS = 86_400_000;
/** Stops a runaway rule (every second, say); a daily event reaches ~50 years. */
const MAX_STEPS = 20_000;

// ---------------------------------------------------------------- time zones

const formats = new Map<string, Intl.DateTimeFormat | null>();

function formatFor(zone: string): Intl.DateTimeFormat | null {
  let format = formats.get(zone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        hourCycle: 'h23',
      });
    } catch {
      format = null; // not an IANA name
    }
    formats.set(zone, format);
  }
  return format;
}

/** The wall clock in `zone` at an instant, written as if it were UTC. */
function wallAt(instant: number, zone: string): number {
  const p: Record<string, number> = {};
  for (const part of formatFor(zone)!.formatToParts(instant)) p[part.type] = Number(part.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/** The instant a wall clock in `zone` means. A time a DST change skips moves
 * forward; one that happens twice is the first. */
function instantAt(wall: number, zone: string): number {
  const before = wall - (wallAt(wall - DAY_MS, zone) - (wall - DAY_MS));
  if (wallAt(before, zone) === wall) return before;
  const after = wall - (wallAt(wall + DAY_MS, zone) - (wall + DAY_MS));
  return wallAt(after, zone) === wall ? after : before;
}

const wallOf = (t: ICAL.Time) => Date.UTC(t.year, t.month - 1, t.day, t.isDate ? 0 : t.hour, t.isDate ? 0 : t.minute, t.isDate ? 0 : t.second);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const minuteOf = (ms: number) => new Date(ms).toISOString().slice(0, 16);

/** The IANA zone a property's times are in, or null to use ical.js's own. */
function zoneOf(prop: ICAL.Property): string | null {
  const tzid = prop.getFirstParameter('tzid')?.replace(/^\//, '');
  return tzid && formatFor(tzid) ? tzid : null;
}

function toInstant(t: ICAL.Time, zone: string | null, displayZone: string): number {
  if (t.zone === ICAL.Timezone.utcTimezone) return wallOf(t);
  if (zone) return instantAt(wallOf(t), zone);
  // A zone the feed defines itself (Outlook's "SE Asia Standard Time").
  if (t.zone && t.zone !== ICAL.Timezone.localTimezone) return t.toUnixTime() * 1000;
  return instantAt(wallOf(t), displayZone); // floating: local wherever you are
}

// ------------------------------------------------------------------- reading

export interface IcsCalendar {
  events: ICAL.Component[];
}

/** Throws when the text isn't an iCalendar file. */
export function parseIcs(text: string): IcsCalendar {
  if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(text)) throw new Error('not an iCalendar file');
  const parsed = ICAL.parse(text.replace(/^\uFEFF?\s*/, '')) as unknown[];
  // A file may hold several calendars: ICAL.parse then returns a list.
  const roots = (typeof parsed[0] === 'string' ? [parsed] : parsed) as ConstructorParameters<typeof ICAL.Component>[0][];
  return { events: roots.flatMap((root) => new ICAL.Component(root).getAllSubcomponents('vevent')) };
}

const text = (event: ICAL.Component, name: string): string => String(event.getFirstPropertyValue(name) ?? '').replace(/\s+/g, ' ').trim();

/** Start times: an instant, or for an all-day event the day at 00:00 UTC. */
interface Times {
  prop: ICAL.Property;
  start: ICAL.Time;
  zone: string | null;
  allDay: boolean;
  length: number;
}

function timesOf(event: ICAL.Component, displayZone: string): Times | null {
  const prop = event.getFirstProperty('dtstart');
  const start = prop?.getFirstValue();
  if (!prop || !(start instanceof ICAL.Time)) return null;
  const allDay = start.isDate;
  const zone = zoneOf(prop);
  const at = (t: ICAL.Time, z: string | null) => (allDay ? wallOf(t) : toInstant(t, z, displayZone));
  const endProp = event.getFirstProperty('dtend');
  const end = endProp?.getFirstValue();
  const duration = event.getFirstPropertyValue('duration');
  let length = allDay ? DAY_MS : 0;
  if (endProp && end instanceof ICAL.Time) length = at(end, zoneOf(endProp)) - at(start, zone);
  else if (duration instanceof ICAL.Duration) length = duration.toSeconds() * 1000;
  return { prop, start, zone, allDay, length: Math.max(length, allDay ? DAY_MS : 0) };
}

/** Every start of a recurring event up to `until`, as instants (or days). */
function* startsOf(event: ICAL.Component, times: Times, until: number, displayZone: string): Generator<number> {
  const { start, zone, allDay } = times;
  const at = (t: ICAL.Time, z: string | null) => (allDay ? wallOf(t) : toInstant(t, z, displayZone));
  yield at(start, zone);
  for (const prop of event.getAllProperties('rdate')) {
    for (const value of prop.getValues()) {
      const t = value instanceof ICAL.Period ? value.start : value;
      if (t instanceof ICAL.Time) yield at(t, zoneOf(prop));
    }
  }
  // Step in wall-clock time, so 09:00 stays 09:00 across a DST change.
  const from = start.clone();
  if (zone) from.zone = ICAL.Timezone.localTimezone;
  for (const prop of event.getAllProperties('rrule')) {
    const rule = (prop.getFirstValue() as ICAL.Recur).clone();
    if (zone && rule.until && !rule.until.isDate && rule.until.zone === ICAL.Timezone.utcTimezone) {
      const wall = new Date(wallAt(wallOf(rule.until), zone));
      rule.until = ICAL.Time.fromDateTimeString(wall.toISOString().slice(0, 19));
    }
    const iterator = rule.iterator(from);
    for (let i = 0; i < MAX_STEPS; i++) {
      const next = iterator.next();
      if (!next || wallOf(next) > until + 2 * DAY_MS) break;
      yield at(next, zone);
    }
  }
}

/** Occurrences touching the days `from`..`to` (YYYY-MM-DD, inclusive) as seen
 * in `displayZone`, in order. An event it can't read is skipped. */
export function expandIcs(calendar: IcsCalendar, from: string, to: string, displayZone: string): IcsOccurrence[] {
  const first = Date.parse(`${from}T00:00:00Z`);
  const last = Date.parse(`${to}T00:00:00Z`) + DAY_MS;
  const out: IcsOccurrence[] = [];

  const add = (event: ICAL.Component, times: Times, startAt: number) => {
    // Compare on the display zone's wall clock; the coarse check saves
    // converting years of past occurrences.
    if (startAt > last + 2 * DAY_MS || startAt + times.length < first - 2 * DAY_MS) return;
    const start = times.allDay ? startAt : wallAt(startAt, displayZone);
    const end = times.allDay ? startAt + times.length : wallAt(startAt + times.length, displayZone);
    if (start >= last || (end <= first && start < first)) return;
    const visibility = text(event, 'class').toUpperCase();
    out.push({
      title: text(event, 'summary'),
      location: text(event, 'location') || null,
      allDay: times.allDay,
      start: times.allDay ? dayOf(start) : minuteOf(start),
      end: times.allDay ? dayOf(end - DAY_MS) : minuteOf(end),
      isPrivate: visibility === 'PRIVATE' || visibility === 'CONFIDENTIAL',
    });
  };

  // Changed occurrences come as their own events, naming the one they replace.
  const replaced = new Map<string, Set<number>>();
  for (const event of calendar.events) {
    const prop = event.getFirstProperty('recurrence-id');
    const value = prop?.getFirstValue();
    if (!prop || !(value instanceof ICAL.Time)) continue;
    const uid = text(event, 'uid');
    const set = replaced.get(uid) ?? new Set<number>();
    set.add(value.isDate ? wallOf(value) : toInstant(value, zoneOf(prop), displayZone));
    replaced.set(uid, set);
  }

  for (const event of calendar.events) {
    try {
      if (text(event, 'status').toUpperCase() === 'CANCELLED') continue;
      const times = timesOf(event, displayZone);
      if (!times) continue;
      if (event.hasProperty('recurrence-id')) {
        add(event, times, times.allDay ? wallOf(times.start) : toInstant(times.start, times.zone, displayZone));
        continue;
      }
      const skip = new Set(replaced.get(text(event, 'uid')));
      const skipDays = new Set<string>();
      for (const prop of event.getAllProperties('exdate')) {
        for (const value of prop.getValues()) {
          if (!(value instanceof ICAL.Time)) continue;
          if (value.isDate) skipDays.add(dayOf(wallOf(value)));
          else skip.add(toInstant(value, zoneOf(prop), displayZone));
        }
      }
      const seen = new Set<number>();
      for (const startAt of startsOf(event, times, last, displayZone)) {
        if (seen.has(startAt) || skip.has(startAt)) continue;
        seen.add(startAt);
        if (skipDays.size > 0 && skipDays.has(dayOf(times.allDay ? startAt : wallAt(startAt, times.zone ?? displayZone)))) continue;
        add(event, times, startAt);
      }
    } catch {
      // one malformed event never hides the rest
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}
