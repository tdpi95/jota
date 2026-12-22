import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { addDays } from '../lib/every.js';
import { queryTaskById } from '../lib/index/queries.js';
import { getHistory, revertCommit } from '../lib/vaultGit.js';
import { ensureGitRepo } from '../lib/workspaces.js';
import type { Task } from '../types.js';
import { getHabits } from './habits.js';
import { memoryToday } from './memory.js';
import { createProject, getProject } from './projects.js';
import { createTask, updateTask } from './tasks.js';
import { getToday } from './today.js';

// Milestone 48 (PLAN.md "Recurring tasks and habits").

const TODAY = memoryToday();

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-habits-'));
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
  ensureGitRepo(dir);
  createProject(dir, { name: 'Home' });
  return dir;
}
const tasks = (ws: string): Task[] => getProject(ws, 'home').tasks;
const commits = (ws: string) => Number(execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: ws, encoding: 'utf8' }));

test('completing a recurring task adds exactly one next occurrence above it, in the same commit', () => {
  const ws = scratch();
  const task = createTask(ws, 'home', {
    text: 'Clean the filter',
    due: TODAY,
    every: '2 Weeks',
    priority: 'low',
    tags: ['chores'],
    description: 'Under the sink',
    checklist: [{ text: 'Rinse', done: false }],
  });
  assert.equal(task.every, '2 weeks');
  assert.equal(task.series, null, 'only habits get a series');
  updateTask(ws, 'home', task.id, { checklist: [{ text: 'Rinse', done: true }], status: 'doing' });
  const before = commits(ws);
  updateTask(ws, 'home', task.id, { status: 'done' });
  assert.equal(commits(ws), before + 1);

  const [next, done] = tasks(ws);
  assert.equal(tasks(ws).length, 2);
  assert.deepEqual([done.id, done.status, done.doneAt, done.every], [task.id, 'done', TODAY, '2 weeks']);
  assert.notEqual(next.id, task.id);
  assert.deepEqual(
    [next.status, next.text, next.due, next.priority, next.tags, next.description, next.checklist, next.every, next.spentMinutes],
    ['todo', 'Clean the filter', addDays(TODAY, 14), 'low', ['chores'], 'Under the sink', [{ text: 'Rinse', done: false }], '2 weeks', 0],
  );
  assert.equal(queryTaskById(ws, next.id)?.every, '2 weeks');

  updateTask(ws, 'home', task.id, { priority: 'high' });
  updateTask(ws, 'home', task.id, { status: 'done' });
  assert.equal(tasks(ws).length, 2, 'editing or re-completing a done task adds nothing');
});

test('undoing the completion commit removes the occurrence it created', () => {
  const ws = scratch();
  const task = createTask(ws, 'home', { text: 'Bins', every: 'week' });
  updateTask(ws, 'home', task.id, { status: 'done' });
  const [latest] = getHistory(ws, { limit: 1 });
  assert.match(latest.message, /status todo→done, next due/);
  revertCommit(ws, latest.hash);
  assert.deepEqual(tasks(ws).map((t) => [t.id, t.status]), [[task.id, 'todo']]);
});

test('reopening takes the next occurrence back out, unless it was changed', () => {
  const ws = scratch();
  const task = createTask(ws, 'home', { text: 'Bins', every: 'week' });
  updateTask(ws, 'home', task.id, { status: 'done' });
  updateTask(ws, 'home', task.id, { status: 'todo' });
  assert.deepEqual(tasks(ws).map((t) => t.id), [task.id]);

  updateTask(ws, 'home', task.id, { status: 'done' });
  const next = tasks(ws)[0];
  updateTask(ws, 'home', next.id, { description: 'Bring the glass too' });
  updateTask(ws, 'home', task.id, { status: 'todo' });
  assert.equal(tasks(ws).length, 2, 'a changed occurrence is kept');
});

test('a rule needs a due date and must be valid; clearing it stops the repeat', () => {
  const ws = scratch();
  const task = createTask(ws, 'home', { text: 'Stretch', every: 'day' });
  assert.equal(task.due, TODAY);
  assert.equal(updateTask(ws, 'home', task.id, { due: null }).due, TODAY);
  assert.throws(() => updateTask(ws, 'home', task.id, { every: 'fortnight' }), /every must be a rule/);
  assert.throws(() => createTask(ws, 'home', { text: 'x', every: 'sometimes' }), /every must be a rule/);
  updateTask(ws, 'home', task.id, { every: null });
  updateTask(ws, 'home', task.id, { status: 'done' });
  assert.equal(tasks(ws).length, 1);
});

/** Writes a habit's past occurrences straight into the file: [due, done]. */
function writeHabit(ws: string, history: [string, string | null][], every = 'day', name = 'Read'): void {
  const file = path.join(ws, 'projects', 'home.md');
  const lines = history.map(
    ([due, done], i) =>
      `- [${done ? 'x' : ' '}] ${name}${i} @due(${due}) @every(${every}) @series(s_${name}) @created(2026-01-01T00:00:00Z)${done ? ` @done(${done})` : ''} #habit <!-- id:t_${name}${i} -->`,
  );
  fs.appendFileSync(file, `${lines.join('\n')}\n`);
  createTask(ws, 'home', { text: 'touch the index' });
}

test('a streak counts scheduled days done in a row; a renamed habit keeps it', () => {
  const ws = scratch();
  // Each occurrence has a different name: the series is what links them.
  writeHabit(ws, [
    ['2026-03-01', '2026-03-01'],
    ['2026-03-02', '2026-03-04'], // 2 days late: the 2nd and 3rd were missed
    ['2026-03-05', '2026-03-05'],
    ['2026-03-06', '2026-03-06'],
    ['2026-03-07', null],
  ]);
  const [due] = getHabits(ws, { date: '2026-03-07' });
  assert.deepEqual([due.state, due.streak, due.taskId], ['due', 3, 't_Read4'], 'today still waiting does not break it');
  assert.deepEqual(due.recent.map((d) => d.state), ['done', 'missed', 'missed', 'done', 'done', 'done', 'pending']);
  assert.equal(getHabits(ws, { date: '2026-03-08' })[0].streak, 0, 'a missed day does');

  const [done] = getHabits(ws, { date: '2026-03-06' });
  assert.deepEqual([done.state, done.streak, done.taskId], ['done', 3, 't_Read3']);
});

test('days the rule skips do not break a streak', () => {
  const ws = scratch();
  writeHabit(ws, [['2026-12-17', '2026-12-17'], ['2026-12-18', '2026-12-18'], ['2026-12-21', null]], 'weekday');
  const [habit] = getHabits(ws, { date: '2026-12-20' });
  assert.deepEqual([habit.state, habit.streak], ['upcoming', 2]);
});

test('a habit gets a series when tagged and carries it on; get_today lists it', () => {
  const ws = scratch();
  const task = createTask(ws, 'home', { text: 'Walk', every: 'day', tags: ['habit'] });
  assert.match(task.series ?? '', /^s_[0-9a-f]{6}$/);
  assert.deepEqual(getToday(ws).habits, [{ taskId: task.id, projectSlug: 'home', text: 'Walk', state: 'due', streak: 0 }]);
  updateTask(ws, 'home', task.id, { status: 'done', text: 'Walk 20 minutes' });
  const next = tasks(ws)[0];
  assert.deepEqual([next.series, next.text], [task.series, 'Walk 20 minutes']);
  assert.deepEqual(getToday(ws).habits, [{ taskId: task.id, projectSlug: 'home', text: 'Walk 20 minutes', state: 'done', streak: 1 }]);

  const hidden = { excludedProjects: new Set(['home']) };
  assert.deepEqual(getHabits(ws, { privacy: hidden }), []);
  assert.throws(() => getHabits(ws, { date: 'today' }), /invalid date/);
});
