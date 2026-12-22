import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { firstDue, isRealDate, nextOccurrence, normalizeEveryValue } from './every.js';
import { parseProjectFile, serializeProjectFile, tasksOfProject } from './markdown/project.js';
import { parseProjectBody, serializeTask, tasksOf } from './markdown/taskLine.js';

const next = (rule: string, due: string | null, done: string) => nextOccurrence(rule, due, done)?.due;

test('rules normalize to one spelling; anything else is not a rule', () => {
  const same = ['day', 'weekday', 'week', '2 weeks', 'mon,thu', 'month', 'month on 15', 'year', '3 days!', '3 months on 31', 'weekday!'];
  for (const rule of same) assert.equal(normalizeEveryValue(rule), rule);
  assert.equal(normalizeEveryValue('  2   Weeks ! '), '2 weeks!');
  assert.equal(normalizeEveryValue('thu, MON,mon'), 'mon,thu');
  assert.equal(normalizeEveryValue('sun,sat'), 'sat,sun');
  assert.equal(normalizeEveryValue('1 day'), 'day');
  for (const bad of ['', '!', 'fortnight', 'days', '0 days', '2.5 weeks', 'week on 3', 'month on 32', 'month on 0', 'mon,foo', '-1 days']) {
    assert.equal(normalizeEveryValue(bad), null, bad);
  }
});

test('next dates: month ends, leap years and weekdays', () => {
  assert.equal(next('day', '2026-12-31', '2026-12-31'), '2027-01-01');
  assert.equal(next('2 weeks', '2026-03-03', '2026-03-03'), '2026-03-17');
  assert.equal(next('weekday', '2026-12-18', '2026-12-18'), '2026-12-21', 'Friday to Monday');
  assert.equal(next('mon,thu', '2026-12-21', '2026-12-21'), '2026-12-24');
  assert.equal(next('month on 15', '2026-12-15', '2026-12-15'), '2027-01-15');
  assert.equal(next('month on 15', '2026-12-03', '2026-12-03'), '2026-12-15', 'a due date off the rule finds it again');
  assert.equal(next('month on 31', '2028-01-31', '2028-01-31'), '2028-02-29');
  assert.equal(next('month on 31', '2028-02-29', '2028-02-29'), '2028-03-31');
  assert.equal(next('year', '2028-02-29', '2028-02-29'), '2029-02-28');
  assert.deepEqual(nextOccurrence('month', '2026-01-31', '2026-01-31'), { due: '2026-02-28', every: 'month on 31' }, 'does not drift to the 28th');
  assert.deepEqual(nextOccurrence('month', '2026-01-15', '2026-01-15'), { due: '2026-02-15', every: 'month' });
});

test('done late skips to the next scheduled date still ahead; done early keeps the schedule', () => {
  assert.equal(next('day', '2026-12-10', '2026-12-22'), '2026-12-23');
  assert.equal(next('week', '2026-12-07', '2026-12-16'), '2026-12-21', 'still a Monday');
  assert.equal(next('week', '2026-12-21', '2026-12-18'), '2026-12-28');
  assert.equal(next('month', '2026-01-31', '2026-03-31'), '2026-04-30');
});

test('a ! rule counts from the day it was done', () => {
  assert.equal(next('3 days!', '2026-12-10', '2026-12-14'), '2026-12-17');
  assert.equal(next('3 days!', '2026-12-20', '2026-12-18'), '2026-12-21');
  assert.deepEqual(nextOccurrence('month!', '2026-01-10', '2026-01-31'), { due: '2026-02-28', every: 'month!' });
  assert.equal(next('week', null, '2026-12-18'), '2026-12-25', 'no due date: from completion too');
  assert.equal(next('week', 'soon', '2026-12-18'), '2026-12-25', 'a hand-typed bad date reads as none');
});

test('the first due date is today, or the first day the rule names', () => {
  assert.equal(firstDue('day', '2026-12-19'), '2026-12-19');
  assert.equal(firstDue('weekday', '2026-12-19'), '2026-12-21', 'a Saturday');
  assert.equal(firstDue('mon,thu', '2026-12-21'), '2026-12-21');
  assert.equal(firstDue('month on 15', '2026-12-19'), '2027-01-15');
  assert.equal(firstDue('3 months on 20', '2026-12-19'), '2026-12-20');
  assert.equal(isRealDate('2026-02-30'), false);
});

test('a project with every rule form round-trips byte for byte', () => {
  const original = readFileSync(new URL('./markdown/__fixtures__/project-recurring.md', import.meta.url), 'utf8');
  const parsed = parseProjectFile(original);
  assert.equal(serializeProjectFile(parsed), original);
  const tasks = tasksOfProject(parsed);
  assert.deepEqual(tasks.map((t) => t.every), ['day', 'day', 'weekday', 'week', '2 weeks', 'mon,thu', 'month', 'month on 15', 'year', '3 days!']);
  assert.deepEqual([tasks[0].series, tasks[2].series], ['s_1a2b3c', null]);
});

test('tokens read in any order; an unknown rule reads as no recurrence', () => {
  const [a, b] = tasksOf(
    parseProjectBody(
      '- [ ] #habit A @series(s_9) @created(2026-01-01T00:00:00Z) @every( Mon, thu ) <!-- id:t_1 -->\n- [ ] B @every(fortnight) @created(2026-01-01T00:00:00Z) <!-- id:t_2 -->',
    ),
  );
  assert.deepEqual([a.text, a.every, a.series], ['A', 'mon,thu', 's_9']);
  assert.equal(b.every, null);
  assert.equal(serializeTask(b).includes('@every'), false);
});
