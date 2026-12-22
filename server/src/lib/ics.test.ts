import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { expandIcs, parseIcs } from './ics.js';

const HCM = 'Asia/Ho_Chi_Minh';
const NY = 'America/New_York';
const work = parseIcs(readFileSync(new URL('./__fixtures__/work.ics', import.meta.url), 'utf8'));
const starts = (title: string, zone: string) =>
  expandIcs(work, '2026-02-01', '2026-04-30', zone).filter((e) => e.title.startsWith(title)).map((e) => e.start);
const event = (...lines: string[]) =>
  parseIcs(['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:x', 'SUMMARY:X', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));

test('a weekly meeting in another zone: DST, a skipped week, a moved and a cancelled one, UNTIL', () => {
  // New York goes to summer time on 2026-03-08: 09:00 there is 21:00, then 20:00.
  assert.deepEqual(starts('Standup', HCM), ['2026-02-23T21:00', '2026-03-02T21:00', '2026-03-17T22:00', '2026-03-30T20:00']);
  assert.deepEqual(starts('Standup', NY), ['2026-02-23T09:00', '2026-03-02T09:00', '2026-03-17T11:00', '2026-03-30T09:00']);
});

test('one day: all-day events first, each zone converted, private marked', () => {
  const day = expandIcs(work, '2026-03-11', '2026-03-11', HCM);
  assert.deepEqual(day.map((e) => [e.title, e.start, e.end, e.allDay, e.isPrivate]), [
    ['Offsite', '2026-03-10', '2026-03-12', true, false],
    ['Birthday', '2026-03-11', '2026-03-11', true, false],
    ['Doctor', '2026-03-11T09:00', '2026-03-11T10:00', false, true],
    ['Review, part 2', '2026-03-11T14:00', '2026-03-11T15:30', false, false],
    ['Late show', '2026-03-11T22:00', '2026-03-12T00:00', false, false],
  ]);
  const next = expandIcs(work, '2026-03-12', '2026-03-12', HCM).map((e) => e.title);
  assert.deepEqual(next, ['Offsite'], 'ending at midnight is not the next day');
  assert.deepEqual(expandIcs(work, '2026-03-13', '2026-03-13', HCM), [], 'an all-day DTEND is exclusive');
});

test('UNTIL in UTC keeps the last occurrence in zones ahead of UTC', () => {
  const calendar = event(`DTSTART;TZID=${HCM}:20260301T090000`, 'RRULE:FREQ=DAILY;UNTIL=20260303T020000Z');
  assert.deepEqual(expandIcs(calendar, '2026-03-01', '2026-03-31', HCM).map((e) => e.start), [
    '2026-03-01T09:00',
    '2026-03-02T09:00',
    '2026-03-03T09:00',
  ]);
});

test('floating times stay put, RDATE adds, times around a DST change are real', () => {
  const floating = event('DTSTART:20260301T090000', 'RDATE:20260305T100000');
  assert.deepEqual(expandIcs(floating, '2026-03-01', '2026-03-31', NY).map((e) => e.start), ['2026-03-01T09:00', '2026-03-05T10:00']);
  const daily = event(`DTSTART;TZID=${NY}:20261031T013000`, 'DURATION:PT30M', 'RRULE:FREQ=DAILY;COUNT=3');
  assert.deepEqual(expandIcs(daily, '2026-10-31', '2026-11-03', 'UTC').map((e) => e.start), ['2026-10-31T05:30', '2026-11-01T05:30', '2026-11-02T06:30']);
});

test('a broken event is skipped, a runaway rule ends, and other text is refused', () => {
  const mixed = parseIcs(
    'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nSUMMARY:No start\nEND:VEVENT\nBEGIN:VEVENT\nUID:b\nSUMMARY:Fine\nDTSTART:20260301T090000Z\nEND:VEVENT\nEND:VCALENDAR',
  );
  assert.deepEqual(expandIcs(mixed, '2026-03-01', '2026-03-01', 'UTC').map((e) => e.title), ['Fine']);
  expandIcs(event('DTSTART:20200101T000000Z', 'RRULE:FREQ=SECONDLY'), '2026-03-01', '2026-03-01', 'UTC');
  assert.throws(() => parseIcs('<html>Sign in</html>'), /not an iCalendar file/);
});
