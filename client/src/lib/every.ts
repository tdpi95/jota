// Recurrence rules as the form edits and shows them (milestone 48). The
// server owns the grammar (server/src/lib/every.ts) and validates what is
// saved; this reads the canonical spelling back into words.

import type { TFunction } from 'i18next';

/** The choices the form offers by name; anything else is "Custom". */
export const EVERY_PRESETS = ['day', 'weekday', 'week', '2 weeks', 'month', 'year'] as const;

const DAY_INDEX: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const INTERVAL_RE = /^(?:([1-9]\d{0,2}) )?(day|week|month|year)(s)?(?: on ([1-9]\d?))?$/;

/** Splits off the "count from the day it's done" mark. */
export function splitEvery(rule: string): { base: string; fromDone: boolean } {
  const value = rule.trim().toLowerCase().replace(/\s+/g, ' ');
  return value.endsWith('!') ? { base: value.slice(0, -1).trim(), fromDone: true } : { base: value, fromDone: false };
}

export function isValidEvery(rule: string): boolean {
  const { base } = splitEvery(rule);
  if (base === 'weekday') return true;
  const m = INTERVAL_RE.exec(base);
  if (m) return !(m[3] && !m[1]) && (!m[4] || (m[2] === 'month' && Number(m[4]) <= 31));
  return base !== '' && base.split(',').every((d) => d.trim() in DAY_INDEX);
}

/** "Every 2 weeks", "Every Mon, Thu", "Every month on day 15". */
export function everyLabel(rule: string, t: TFunction, language: string): string {
  const { base, fromDone } = splitEvery(rule);
  const m = INTERVAL_RE.exec(base);
  let label: string;
  if (base === 'weekday') label = t('every.weekday');
  else if (m) {
    label = t(`every.${m[2]}`, { count: Number(m[1] ?? 1) });
    if (m[4]) label = t('every.onDay', { rule: label, day: m[4] });
  } else {
    const format = new Intl.DateTimeFormat(language, { weekday: 'short', timeZone: 'UTC' });
    // 2023-01-01 was a Sunday.
    const days = base.split(',').map((d) => format.format(new Date(Date.UTC(2023, 0, 1 + (DAY_INDEX[d.trim()] ?? 0)))));
    label = t('every.days', { days: days.join(', ') });
  }
  return fromDone ? t('every.fromDone', { rule: label }) : label;
}
