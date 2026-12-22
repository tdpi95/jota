// Milestone 22 (PLAN.md "Concurrent writes"): edits based on old content,
// and two processes writing at once.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as journal from '../services/journal.js';
import * as memory from '../services/memory.js';
import * as notes from '../services/notes.js';
import * as projects from '../services/projects.js';
import * as tasks from '../services/tasks.js';
import { ChangedElsewhereError, versionOf } from './editGuard.js';
import { ensureGitHistory, getHistory } from './vaultGit.js';
import { withVaultLock } from './vaultLock.js';
import { scaffoldWorkspaceDirs } from './workspaces.js';

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-concurrent-'));
  scaffoldWorkspaceDirs(dir);
  ensureGitHistory(dir);
  return dir;
}

const changed = (fields: string[]) => (err: unknown) => {
  assert.ok(err instanceof ChangedElsewhereError, String(err));
  assert.equal(err.statusCode, 409);
  assert.equal(err.code, 'changed-elsewhere');
  assert.deepEqual(err.details.fields, fields);
  return true;
};

test('an open task form does not revert what changed meanwhile', () => {
  const ws = workspace();
  projects.createProject(ws, { name: 'Home' });
  const task = tasks.createTask(ws, 'home', { text: 'Paint', description: 'white', tags: ['diy'] });
  const { text, due, description, tags } = task;
  const base = { text, due, description, tags };

  tasks.updateTask(ws, 'home', task.id, { due: '2027-01-02', description: 'blue' }, 'mcp:update_task');
  // The form sends every field; only the title was edited.
  const saved = tasks.updateTask(ws, 'home', task.id, { ...base, text: 'Paint the wall', base });
  assert.equal(saved.text, 'Paint the wall');
  assert.equal(saved.due, '2027-01-02');
  assert.equal(saved.description, 'blue');

  // The same field on both sides is refused, and nothing is written.
  const before = fs.readFileSync(path.join(ws, 'projects', 'home.md'), 'utf8');
  assert.throws(() => tasks.updateTask(ws, 'home', task.id, { text: 'Other', description: 'green', base }), changed(['text', 'description']));
  assert.equal(fs.readFileSync(path.join(ws, 'projects', 'home.md'), 'utf8'), before);
  // Both sides making the same change is no conflict; no base means last write wins.
  tasks.updateTask(ws, 'home', task.id, { description: 'blue', base });
  assert.equal(tasks.updateTask(ws, 'home', task.id, { description: 'green' }).description, 'green');
  assert.throws(() => tasks.updateTask(ws, 'home', task.id, { text: 'x', base: 'no' as never }), /base must be an object/);
});

test('journal, notes, projects and memories refuse the same way', () => {
  const ws = workspace();
  const origin = 'mcp:test';

  journal.putJournalEntry(ws, '2027', '2027-01-01', { body: 'one', tags: [] });
  journal.linkTask(ws, '2027', '2027-01-01', 't_00000000');
  const dayBase = { body: 'one', tags: [] };
  assert.equal(journal.putJournalEntry(ws, '2027', '2027-01-01', { body: 'one two', tags: [], base: dayBase }).body, 'one two');
  assert.throws(() => journal.putJournalEntry(ws, '2027', '2027-01-01', { body: 'one three', base: dayBase }), changed(['body']));
  // A day first written on two devices at once.
  journal.putJournalEntry(ws, '2027', '2027-01-02', { body: 'phone' });
  assert.throws(() => journal.putJournalEntry(ws, '2027', '2027-01-02', { body: 'laptop', base: { body: '', tags: [] } }), changed(['body']));

  const note = notes.createNote(ws, { title: 'N', body: 'a' });
  notes.updateNote(ws, note.slug, { body: 'b' }, origin);
  const noteBase = { title: 'N', tags: [], body: 'a' };
  assert.equal(notes.updateNote(ws, note.slug, { ...noteBase, title: 'M', base: noteBase }).body.trim(), 'b');
  assert.throws(() => notes.updateNote(ws, note.slug, { body: 'c', base: noteBase }), changed(['body']));

  projects.createProject(ws, { name: 'Work', description: 'old' });
  projects.updateProject(ws, 'work', { description: 'new' }, origin);
  assert.throws(() => projects.updateProject(ws, 'work', { description: 'mine', base: { description: 'old' } }), changed(['description']));

  const writer = { source: 'user', origin: 'api' };
  const made = memory.createMemory(ws, { type: 'fact', description: 'Has a cat' }, writer);
  assert.ok(made.created);
  memory.updateMemory(ws, made.memory.slug, { description: 'Has two cats' }, writer);
  assert.throws(() => memory.updateMemory(ws, made.memory.slug, { description: 'Has a dog', base: { description: 'Has a cat' } }, writer), changed(['description']));
});

test('a version matches until the item changes, however it was read', () => {
  const ws = workspace();
  const created = notes.createNote(ws, { title: 'V', body: 'text' });
  const version = versionOf(notes.getNote(ws, created.slug));
  assert.equal(version, versionOf(created));
  notes.updateNote(ws, created.slug, { body: 'more', expectedVersion: version });
  assert.throws(() => notes.updateNote(ws, created.slug, { body: 'again', expectedVersion: version }), /Read it again/);

  // Another task in the same file doesn't count.
  projects.createProject(ws, { name: 'P' });
  const a = tasks.createTask(ws, 'p', { text: 'a' });
  const seen = versionOf(projects.getProject(ws, 'p').tasks[0]);
  tasks.createTask(ws, 'p', { text: 'b' });
  tasks.updateTask(ws, 'p', a.id, { due: '2027-01-01', expectedVersion: seen });
});

const helper = `
  import * as tasks from ${JSON.stringify(new URL('../services/tasks.ts', import.meta.url).href)};
  const [ws, name] = process.argv.slice(-2);
  for (let i = 0; i < 6; i++) tasks.createTask(ws, 'shared', { text: name + i });
`;
function writerProcess(ws: string, name: string): Promise<number | null> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', helper, ws, name], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return new Promise((resolve) => child.on('exit', resolve));
}

test('processes writing to one file at once lose nothing', async () => {
  const ws = workspace();
  projects.createProject(ws, { name: 'Shared' });
  assert.deepEqual(await Promise.all(['a', 'b', 'c'].map((n) => writerProcess(ws, n))), [0, 0, 0]);
  const texts = projects.getProject(ws, 'shared').tasks.map((t) => t.text).sort();
  assert.deepEqual(texts, ['a', 'b', 'c'].flatMap((n) => [0, 1, 2, 3, 4, 5].map((i) => n + i)));
  assert.equal(getHistory(ws, { limit: 100 }).filter((c) => c.message.includes('create_task')).length, 18);
});

test('a writer waits for another process, then gives up without writing', async () => {
  const ws = workspace();
  const lockUrl = JSON.stringify(new URL('./vaultLock.ts', import.meta.url).href);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e',
      `import { withVaultLock } from ${lockUrl};
       withVaultLock(process.argv.at(-1), () => { process.stdout.write('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000); });`, ws],
    { cwd: fileURLToPath(new URL('../..', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise((resolve) => child.stdout!.once('data', resolve));
  assert.throws(() => withVaultLock(ws, () => assert.fail('ran without the lock'), 100), { statusCode: 503, code: 'busy' });
  // A killed process leaves nothing behind.
  child.kill('SIGKILL');
  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(withVaultLock(ws, () => withVaultLock(ws, () => 'nested')), 'nested');
  assert.ok(!fs.readFileSync(path.join(ws, '.gitignore'), 'utf8').includes('write-lock')); // covered by .jota/
});

test('a folder jota never opened gets no lock file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-concurrent-'));
  assert.equal(withVaultLock(dir, () => 1), 1);
  assert.deepEqual(fs.readdirSync(dir), []);
});
