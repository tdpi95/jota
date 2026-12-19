import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { getHistory } from '../lib/vaultGit.js';
import { readRegistry, writeRegistry } from '../lib/workspaces.js';
import { getJournalEntry, putJournalEntry } from '../services/journal.js';
import { createProject } from '../services/projects.js';
import { buildBriefing } from '../services/recall.js';
import { createTask, updateTask } from '../services/tasks.js';
import { getToday } from '../services/today.js';
import { addWorkspace } from '../services/workspaces.js';
import { MCP_INSTRUCTIONS, registerTools, type McpScope } from './tools.js';

// Milestone 45 (PLAN.md "Daily plan"): get_today and set_daily_plan through a
// real MCP client, like memory.test.ts.

interface Setup {
  homeDir: string;
  ws: string;
}

function setup(): Setup {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-today-home-'));
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jota-today-ws-')), 'vault');
  addWorkspace({ path: ws, name: 'Vault' }, homeDir);
  return { homeDir, ws };
}

async function connect(s: Setup, scope?: McpScope): Promise<Client> {
  const server = new McpServer({ name: 'jota-test', version: '0.0.0' }, { instructions: MCP_INSTRUCTIONS });
  registerTools(server, { path: s.ws, id: null }, { homeDir: s.homeDir, scope });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'Claude Code', version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

async function call<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  assert.notEqual(result.isError, true, `${name} failed: ${JSON.stringify(result.content)}`);
  const [first] = result.content;
  assert.ok(first && first.type === 'text');
  return JSON.parse(first.text) as T;
}

async function callError(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  assert.equal(result.isError, true, `${name} should have failed: ${JSON.stringify(result.content)}`);
  const [first] = result.content;
  assert.ok(first && first.type === 'text');
  return first.text;
}

interface TodayResult {
  date: string;
  plan: { markdown: string; tasks: { id: string; status: string }[]; missing: string[] } | null;
  tasks: { overdue: { id: string }[]; dueToday: { id: string }[]; doing: { id: string }[] };
  counts: { overdue: number; dueToday: number; doing: number; open: number };
  previousDay: { date: string; firstLines: string[]; plan: string | null } | null;
}

const DAY = '2026-03-10';

test('get_today buckets overdue, due-today and doing tasks, highest priority first, and finds the previous day', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Work' });
  const late = createTask(s.ws, 'work', { text: 'Late low', due: '2026-03-01', priority: 'low' });
  const lateHigh = createTask(s.ws, 'work', { text: 'Late high', due: '2026-03-05', priority: 'high' });
  const today = createTask(s.ws, 'work', { text: 'Due today', due: DAY });
  const doing = createTask(s.ws, 'work', { text: 'In progress', due: '2026-03-01' });
  updateTask(s.ws, 'work', doing.id, { status: 'doing' });
  createTask(s.ws, 'work', { text: 'Later', due: '2026-04-01' });
  // The previous day with text is two days back; its plan is reported apart from its lines.
  putJournalEntry(s.ws, '2026', '2026-03-08', { body: '## Plan\n\n- [[t_old00001]]\n\n---\n\n# Long day\nShipped the beta.\n' });
  putJournalEntry(s.ws, '2026', '2026-03-09', { tags: ['travel'] });

  const client = await connect(s);
  const result = await call<TodayResult>(client, 'get_today', { date: DAY });
  assert.equal(result.date, DAY);
  assert.equal(result.plan, null);
  assert.deepEqual(result.tasks.overdue.map((t) => t.id), [lateHigh.id, late.id]);
  assert.deepEqual(result.tasks.dueToday.map((t) => t.id), [today.id]);
  assert.deepEqual(result.tasks.doing.map((t) => t.id), [doing.id]);
  assert.deepEqual(result.counts, { overdue: 2, dueToday: 1, doing: 1, open: 5, inbox: 0 });
  assert.deepEqual(result.previousDay, { date: '2026-03-08', firstLines: ['Long day', 'Shipped the beta.'], plan: '- [[t_old00001]]' });
});

test('set_daily_plan creates the entry, commits [mcp:set_daily_plan], and get_today returns the plan with live task status', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Work' });
  const a = createTask(s.ws, 'work', { text: 'Write the report' });
  const b = createTask(s.ws, 'work', { text: 'Call the bank' });
  const client = await connect(s);

  const saved = await call<{ date: string; plan: string }>(client, 'set_daily_plan', {
    date: DAY,
    markdown: `1. [[${a.id}]]\n2. [[${b.id}|bank]]\n3. [[t_gone0000]]`,
  });
  assert.equal(saved.plan, `1. [[${a.id}]]\n2. [[${b.id}|bank]]\n3. [[t_gone0000]]`);
  const file = fs.readFileSync(path.join(s.ws, 'journal', '2026', `${DAY}.md`), 'utf8');
  assert.match(file, /\n## Plan\n\n1\. \[\[t_/);
  assert.match(file, /\n---\n$/);
  assert.equal(getHistory(s.ws)[0].message, `[mcp:set_daily_plan] set_daily_plan ${DAY}`);

  updateTask(s.ws, 'work', a.id, { status: 'done' });
  const result = await call<TodayResult>(client, 'get_today', { date: DAY });
  assert.deepEqual(result.plan?.tasks.map((t) => [t.id, t.status]), [[a.id, 'done'], [b.id, 'todo']]);
  assert.deepEqual(result.plan?.missing, ['t_gone0000']);
});

test('set_daily_plan replaces only the plan, keeps the rest of the day, and an empty plan removes it', async () => {
  const s = setup();
  putJournalEntry(s.ws, '2026', DAY, { body: 'Woke up early.\n\n## Notes\nKeep this.\n', tags: ['work'], linkedTasks: ['t_link0001'] });
  const client = await connect(s);

  await call(client, 'set_daily_plan', { date: DAY, markdown: '- first' });
  await call(client, 'set_daily_plan', { date: DAY, markdown: '- second' });
  let entry = getJournalEntry(s.ws, '2026', DAY);
  assert.equal(entry.body, '## Plan\n\n- second\n\n---\n\nWoke up early.\n\n## Notes\nKeep this.');
  assert.deepEqual(entry.frontmatter.tags, ['work']);
  assert.deepEqual(entry.frontmatter.linkedTasks, ['t_link0001']);

  const commits = getHistory(s.ws).length;
  await call(client, 'set_daily_plan', { date: DAY, markdown: '- second\n' });
  assert.equal(getHistory(s.ws).length, commits, 'an unchanged plan makes no commit');

  const cleared = await call<{ plan: string | null }>(client, 'set_daily_plan', { date: DAY, markdown: '' });
  assert.equal(cleared.plan, null);
  entry = getJournalEntry(s.ws, '2026', DAY);
  assert.equal(entry.body, 'Woke up early.\n\n## Notes\nKeep this.');

  // Clearing a day that has no file creates nothing.
  await call(client, 'set_daily_plan', { date: '2026-03-11', markdown: '' });
  assert.equal(fs.existsSync(path.join(s.ws, 'journal', '2026', '2026-03-11.md')), false);
});

test('set_daily_plan refuses to drop an encrypted token from the plan', async () => {
  const s = setup();
  putJournalEntry(s.ws, '2026', DAY, { body: '## Plan\n\n- `jota-enc:v1:abc`\n\n---\n\nRest.\n' });
  const client = await connect(s);
  assert.match(await callError(client, 'set_daily_plan', { date: DAY, markdown: '- new plan' }), /jota-enc/);
  // Keeping the token is fine.
  await call(client, 'set_daily_plan', { date: DAY, markdown: '- `jota-enc:v1:abc`\n- and more' });
  assert.match(getJournalEntry(s.ws, '2026', DAY).body, /jota-enc:v1:abc/);
});

test('private and excluded tasks stay out of get_today; a private day has no plan for agents and refuses a new one', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Public' });
  createProject(s.ws, { name: 'Health' });
  const shown = createTask(s.ws, 'public', { text: 'Water the plants', due: DAY });
  const secret = createTask(s.ws, 'public', { text: 'See the therapist', tags: ['private'], due: DAY });
  const excluded = createTask(s.ws, 'health', { text: 'Blood test', due: DAY });
  putJournalEntry(s.ws, '2026', DAY, { body: `## Plan\n\n- [[${shown.id}]]\n- [[${secret.id}]]\n- [[${excluded.id}]]\n` });
  putJournalEntry(s.ws, '2026', '2026-03-09', { body: 'Private thoughts', tags: ['private'] });
  putJournalEntry(s.ws, '2026', '2026-03-12', { body: '## Plan\n- secret plan\n', tags: ['private'] });
  const registry = readRegistry(s.homeDir);
  registry.workspaces[0].mcpExcludedProjects = ['health'];
  writeRegistry(registry, s.homeDir);
  const client = await connect(s);

  const result = await call<TodayResult>(client, 'get_today', { date: DAY });
  assert.deepEqual(result.tasks.dueToday.map((t) => t.id), [shown.id]);
  assert.equal(result.counts.open, 1);
  assert.deepEqual(result.plan?.tasks.map((t) => t.id), [shown.id]);
  assert.deepEqual(result.plan?.missing, [secret.id, excluded.id]);
  assert.equal(result.previousDay, null);

  assert.equal((await call<TodayResult>(client, 'get_today', { date: '2026-03-12' })).plan, null);
  assert.match(await callError(client, 'set_daily_plan', { date: '2026-03-12', markdown: '- x' }), /not available/);

  // The app (no privacy policy) sees everything.
  const app = getToday(s.ws, { date: DAY });
  assert.equal(app.counts.dueToday, 3);
  assert.equal(app.plan?.missing.length, 0);
  assert.equal(getToday(s.ws, { date: '2026-03-12' }).plan?.markdown, '- secret plan');
});

test('read scope has get_today but not set_daily_plan, and the instructions mention both', async () => {
  const s = setup();
  const read = (await (await connect(s, 'read')).listTools()).tools.map((t) => t.name);
  assert.ok(read.includes('get_today'));
  assert.ok(!read.includes('set_daily_plan'));
  const propose = (await (await connect(s, 'propose')).listTools()).tools.map((t) => t.name);
  assert.ok(!propose.includes('set_daily_plan'));
  assert.match(MCP_INSTRUCTIONS, /`get_today`/);
  assert.match(MCP_INSTRUCTIONS, /`set_daily_plan`/);
});

test("recall's journal lines skip the day's plan", () => {
  const s = setup();
  putJournalEntry(s.ws, '2020', '2020-03-04', { body: '## Plan\n\n- [[t_aaaa1111]]\n\n---\n\nRead a book.\n' });
  const briefing = buildBriefing(s.ws, { excludedProjects: new Set() });
  assert.deepEqual(briefing.journal, [{ date: '2020-03-04', firstLine: 'Read a book.' }]);
});

test('get_today rejects a malformed date', async () => {
  const client = await connect(setup());
  assert.match(await callError(client, 'get_today', { date: '10/03/2026' }), /invalid date/);
});
