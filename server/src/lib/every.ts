// Recurrence rules: the `@every(...)` token (milestone 48, PLAN.md
// "Recurring tasks and habits"). Pure date arithmetic on `YYYY-MM-DD`
// strings, no clock and no time zone: callers pass "today".
//
//   day | weekday | week | month | year       every one of them
//   3 days | 2 weeks | 6 months | 2 years     every N
//   mon,thu                                    on those weekdays
//   month on 15 | 3 months on 31              on that day (the last day of a
//                                              shorter month)
//   <any>!                                     counted from the day it was
//                                              done, not from the due date

type Unit = 'day' | 'week' | 'month' | 'year';

type Schedule =
  | { kind: 'interval'; every: number; unit: Unit; on: number | null }
  | { kind: 'weekdays'; days: number[] };

export interface EveryRule {
  schedule: Schedule;
  fromCompletion: boolean;
  /** The one spelling written to disk. */
  text: string;
}

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** Written Monday first. */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const WORKDAYS = [1, 2, 3, 4, 5];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a rule leniently on case and spacing; null when it isn't one. */
export function parseEvery(raw: string): EveryRule | null {
  let value = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  const fromCompletion = value.endsWith('!');
  if (fromCompletion) value = value.slice(0, -1).trim();
  const bang = fromCompletion ? '!' : '';

  if (value === 'weekday') {
    return { schedule: { kind: 'weekdays', days: WORKDAYS }, fromCompletion, text: `weekday${bang}` };
  }

  const interval = /^(?:([1-9]\d{0,2}) )?(day|week|month|year)(s)?(?: on ([1-9]\d?))?$/.exec(value);
  if (interval) {
    const every = interval[1] ? Number(interval[1]) : 1;
    const unit = interval[2] as Unit;
    const on = interval[4] ? Number(interval[4]) : null;
    if (interval[3] && !interval[1]) return null; // "days" without a number
    if (on !== null && (unit !== 'month' || on > 31)) return null;
    const text = `${every === 1 ? unit : `${every} ${unit}s`}${on === null ? '' : ` on ${on}`}${bang}`;
    return { schedule: { kind: 'interval', every, unit, on }, fromCompletion, text };
  }

  const days = value.split(',').map((d) => DAY_NAMES.indexOf(d.trim()));
  if (days.includes(-1)) return null;
  const sorted = DAY_ORDER.filter((d) => days.includes(d));
  return { schedule: { kind: 'weekdays', days: sorted }, fromCompletion, text: `${sorted.map((d) => DAY_NAMES[d]).join(',')}${bang}` };
}

/** The canonical spelling of a rule, or null when it isn't one. */
export function normalizeEveryValue(raw: string): string | null {
  return parseEvery(raw)?.text ?? null;
}

export function isRealDate(value: string | null): value is string {
  const m = value ? DATE_RE.exec(value) : null;
  if (!m) return false;
  return format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))) === value;
}

function toUtc(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function format(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return format(d);
}

function addMonths(date: string, months: number, day: number): string {
  const d = toUtc(date);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return format(first);
}

/** Every scheduled date after `base`, ascending, without end. Each one is
 * counted from `base` itself, so a short month never shifts later ones. */
export function* scheduleAfter(rule: EveryRule, base: string): Generator<string, never> {
  const s = rule.schedule;
  if (s.kind === 'weekdays') {
    for (let d = addDays(base, 1); ; d = addDays(d, 1)) if (s.days.includes(toUtc(d).getUTCDay())) yield d;
  }
  if (s.unit === 'day' || s.unit === 'week') {
    const step = s.every * (s.unit === 'week' ? 7 : 1);
    for (let k = 1; ; k++) yield addDays(base, k * step);
  }
  const months = s.every * (s.unit === 'year' ? 12 : 1);
  const day = s.on ?? toUtc(base).getUTCDate();
  // "month on 15" from the 3rd: the 15th of the same month comes first.
  for (let k = s.on !== null && s.every === 1 ? 0 : 1; ; k++) {
    const d = addMonths(base, k * months, day);
    if (d > base) yield d;
  }
}

/** The first due date for a rule set on a task without one: today, or the
 * first day from today the rule names. */
export function firstDue(ruleText: string, today: string): string {
  const rule = parseEvery(ruleText);
  if (!rule) return today;
  const s = rule.schedule;
  if (s.kind === 'interval' && s.on === null) return today;
  const monthly: EveryRule = s.kind === 'interval' ? { ...rule, schedule: { ...s, every: 1 } } : rule;
  return scheduleAfter(monthly, addDays(today, -1)).next().value;
}

/**
 * The occurrence after one that was due on `due` and done on `doneOn`: the
 * first scheduled date later than both, so finishing late never leaves a
 * pile of overdue copies. `every` is the rule the next occurrence carries: a
 * plain `month` from the 31st becomes `month on 31` once a shorter month
 * clamps it, or it would drift to the 28th for good.
 */
export function nextOccurrence(ruleText: string, due: string | null, doneOn: string): { due: string; every: string } | null {
  const rule = parseEvery(ruleText);
  if (!rule) return null;
  const base = rule.fromCompletion || !isRealDate(due) ? doneOn : due;
  const floor = base > doneOn ? base : doneOn;
  let next = '';
  for (const d of scheduleAfter(rule, base)) {
    if (d > floor) {
      next = d;
      break;
    }
  }
  const s = rule.schedule;
  const clamped =
    s.kind === 'interval' && s.unit === 'month' && s.on === null && !rule.fromCompletion && next.slice(8) < base.slice(8);
  return { due: next, every: clamped ? `${rule.text} on ${Number(base.slice(8))}` : rule.text };
}
