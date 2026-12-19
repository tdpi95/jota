import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { queryTaskById } from '../lib/index/queries.js';
import { ensureGitRepo } from '../lib/workspaces.js';
import { captureToInbox, captureToTask, getInbox } from './inbox.js';
import { linkTask } from './journal.js';
import { createProject, getProject, listProjects } from './projects.js';
import { createTask, getJournalLinksForTask, moveTask, updateTask } from './tasks.js';
import { getToday } from './today.js';

// Milestone 47 (PLAN.md "Inbox — milestone 47"): the reserved inbox project
// and move_task.

function scratchWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-inbox-'));
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
  ensureGitRepo(dir);
  return dir;
}

function git(ws: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: ws, encoding: 'utf8' }).trim();
}

test('the inbox reads as empty until the first capture creates it, in the same commit as the task', () => {
  const ws = scratchWorkspace();
  assert.deepEqual(getInbox(ws), { slug: 'inbox', name: 'Inbox', exists: false, tasks: [], count: 0 });
  assert.equal(getProject(ws, 'inbox').tasks.length, 0, 'get_project("inbox") does not 404 before first use');
  assert.equal(fs.existsSync(path.join(ws, 'projects', 'inbox.md')), false, 'reading does not create it');

  const before = Number(git(ws, 'rev-list', '--all', '--count'));
  const task = captureToInbox(ws, { text: 'Call the plumber', description: 'Kitchen sink' });
  assert.equal(Number(git(ws, 'rev-list', '--all', '--count')), before + 1, 'one commit');
  assert.match(git(ws, 'log', '-1', '--format=%s'), new RegExp(`^\\[api\\] create_task ${task.id} \\(inbox\\)$`));
  const file = fs.readFileSync(path.join(ws, 'projects', 'inbox.md'), 'utf8');
  assert.match(file, /^name: Inbox$/m);
  assert.match(file, /- \[ \] Call the plumber/);

  createTask(ws, 'inbox', { text: 'Second capture' });
  const done = createTask(ws, 'inbox', { text: 'Already handled' });
  updateTask(ws, 'inbox', done.id, { status: 'done' });
  const inbox = getInbox(ws);
  assert.equal(inbox.exists, true);
  assert.deepEqual(inbox.tasks.map((t) => t.text), ['Call the plumber', 'Second capture'], 'open tasks, oldest first');
  assert.equal(listProjects(ws).some((p) => p.slug === 'inbox'), true);
  assert.equal(getToday(ws).counts.inbox, 2);
});

test('move_task moves the whole task block in one commit; id, timer, journal links and the index follow', () => {
  const ws = scratchWorkspace();
  createProject(ws, { name: 'Home' });
  const task = createTask(ws, 'inbox', {
    text: 'Fix the gate',
    due: '2026-04-01',
    priority: 'high',
    tags: ['diy'],
    description: 'Hinge is loose\n\nBuy screws',
    checklist: [
      { text: 'Measure', done: true },
      { text: 'Buy screws', done: false },
    ],
  });
  updateTask(ws, 'inbox', task.id, { status: 'doing' });
  linkTask(ws, '2026', '2026-03-30', task.id);
  const other = createTask(ws, 'inbox', { text: 'Stays here' });
  const inboxBefore = fs.readFileSync(path.join(ws, 'projects', 'inbox.md'), 'utf8');
  const block = inboxBefore.slice(inboxBefore.indexOf('- [/] Fix the gate'), inboxBefore.indexOf('- [ ] Stays here'));
  const count = Number(git(ws, 'rev-list', '--all', '--count'));

  const moved = moveTask(ws, 'inbox', task.id, 'home');
  assert.equal(moved.id, task.id);
  assert.equal(Number(git(ws, 'rev-list', '--all', '--count')), count + 1, 'one commit');
  assert.equal(git(ws, 'log', '-1', '--format=%s'), `[api] move_task ${task.id} inbox→home (home)`);
  assert.deepEqual(git(ws, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['projects/home.md', 'projects/inbox.md']);

  const home = fs.readFileSync(path.join(ws, 'projects', 'home.md'), 'utf8');
  assert.ok(home.includes(block.trimEnd()), 'the block is moved byte for byte');
  const after = getProject(ws, 'home').tasks[0];
  assert.equal(after.status, 'doing');
  assert.ok(after.doingSince, 'the doing timer keeps running');
  assert.deepEqual(after.checklist.map((c) => c.done), [true, false]);
  assert.deepEqual(getProject(ws, 'inbox').tasks.map((t) => t.id), [other.id]);
  assert.equal(queryTaskById(ws, task.id)?.projectSlug, 'home', 'the index follows');
  assert.deepEqual(getJournalLinksForTask(ws, task.id), ['2026-03-30'], 'journal links still resolve');

  // Back into the inbox, and the errors.
  moveTask(ws, 'home', task.id, 'inbox');
  assert.equal(getInbox(ws).count, 2);
  assert.throws(() => moveTask(ws, 'inbox', task.id, 'inbox'), /already in "inbox"/);
  assert.throws(() => moveTask(ws, 'inbox', task.id, ''), /toProject is required/);
  assert.throws(() => moveTask(ws, 'inbox', task.id, 'hom'), (err: Error & { statusCode?: number }) => err.statusCode === 404 && /did you mean: home/.test(err.message));
  assert.throws(() => moveTask(ws, 'inbox', 't_nope', 'home'), /no task with id "t_nope"/);
  assert.equal(getInbox(ws).count, 2, 'a failed move changes nothing');
});

test('moving a task out of a project into a fresh workspace inbox creates the inbox', () => {
  const ws = scratchWorkspace();
  createProject(ws, { name: 'Work' });
  const task = createTask(ws, 'work', { text: 'Not sure where this goes' });
  moveTask(ws, 'work', task.id, 'inbox');
  assert.deepEqual(getInbox(ws).tasks.map((t) => t.id), [task.id]);
  assert.equal(getProject(ws, 'work').tasks.length, 0);
});

test('a captured message splits into the task line and its description', () => {
  assert.deepEqual(captureToTask('  \n Buy milk \nfull fat\n'), { text: 'Buy milk', description: 'full fat' });
  assert.deepEqual(captureToTask('Call Mai'), { text: 'Call Mai', description: null });
  assert.deepEqual(captureToTask('', ['![a.jpg](<../attachments/tasks/a.jpg>)'], 'Photo'), {
    text: 'Photo',
    description: '![a.jpg](<../attachments/tasks/a.jpg>)',
  });
  assert.deepEqual(captureToTask('Receipt\r\nfrom the shop', ['[r.pdf](<../attachments/tasks/r.pdf>)']), {
    text: 'Receipt',
    description: 'from the shop\n\n[r.pdf](<../attachments/tasks/r.pdf>)',
  });
  const long = `${'word '.repeat(60)}end`;
  const split = captureToTask(long);
  assert.ok(split.text.length <= 201 && split.text.endsWith('…'));
  assert.equal(`${split.text.slice(0, -1)} ${split.description}`.replace(/\s+/g, ' '), long, 'nothing is lost');
});
