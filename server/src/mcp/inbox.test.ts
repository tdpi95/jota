import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { readRegistry, writeRegistry } from '../lib/workspaces.js';
import { getInbox } from '../services/inbox.js';
import { getJournalEntry, linkTask } from '../services/journal.js';
import { createProject, getProject } from '../services/projects.js';
import { createTask } from '../services/tasks.js';
import { addWorkspace } from '../services/workspaces.js';
import { MCP_INSTRUCTIONS, registerTools, type McpScope } from './tools.js';

// Milestone 47 (PLAN.md "Inbox"): capturing into and sorting the inbox
// through a real MCP client, like today.test.ts.

interface Setup {
  homeDir: string;
  ws: string;
}

function setup(): Setup {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-inbox-home-'));
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jota-inbox-ws-')), 'vault');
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

test('an assistant captures into the inbox and sorts it with move_task', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Home' });
  createProject(s.ws, { name: 'Work' });
  const client = await connect(s);

  const empty = await call<{ tasks: unknown[] }>(client, 'get_project', { slug: 'inbox' });
  assert.deepEqual(empty.tasks, [], 'an empty inbox, not a 404');
  const a = await call<{ id: string }>(client, 'create_task', { projectSlug: 'inbox', text: 'Renew the passport' });
  const b = await call<{ id: string }>(client, 'create_task', { projectSlug: 'inbox', text: 'Draft the Q3 review' });
  assert.equal(getInbox(s.ws).count, 2);

  const moved = await call<{ task: { id: string }; projectSlug: string }>(client, 'move_task', {
    projectSlug: 'inbox',
    taskId: a.id,
    toProject: 'home',
  });
  assert.deepEqual([moved.task.id, moved.projectSlug], [a.id, 'home']);
  await call(client, 'move_task', { projectSlug: 'inbox', taskId: b.id, toProject: 'work' });
  assert.equal(getInbox(s.ws).count, 0);
  assert.deepEqual(getProject(s.ws, 'work').tasks.map((t) => t.id), [b.id]);
  const log = execFileSync('git', ['log', '-2', '--format=%s%n%b'], { cwd: s.ws, encoding: 'utf8' });
  assert.match(log, new RegExp(`\\[mcp:move_task\\] move_task ${b.id} inbox→work \\(work\\)`));
  assert.match(log, /Jota-Client: claude-code/);
});

test('move_task respects MCP privacy and scope; the instructions explain the inbox', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Home' });
  createProject(s.ws, { name: 'Health' });
  const secret = createTask(s.ws, 'inbox', { text: 'Therapist', tags: ['private'] });
  const plain = createTask(s.ws, 'inbox', { text: 'Book the dentist' });
  const registry = readRegistry(s.homeDir);
  registry.workspaces[0].mcpExcludedProjects = ['health'];
  writeRegistry(registry, s.homeDir);
  const client = await connect(s);

  assert.match(await callError(client, 'move_task', { projectSlug: 'inbox', taskId: secret.id, toProject: 'home' }), /no task with id/);
  assert.match(await callError(client, 'move_task', { projectSlug: 'inbox', taskId: plain.id, toProject: 'health' }), /no project with slug "health"/);
  assert.equal(getInbox(s.ws).count, 2, 'nothing moved');

  const reader = await connect(s, 'read');
  const { tools } = await reader.listTools();
  assert.equal(tools.some((t) => t.name === 'move_task'), false, 'read scope cannot move');
  assert.match(MCP_INSTRUCTIONS, /`inbox`/);
  assert.match(MCP_INSTRUCTIONS, /move_task/);
});

test('recurring tasks over MCP: create with a rule, complete, one next occurrence (milestone 48)', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Home' });
  const client = await connect(s);
  const task = await call<{ id: string }>(client, 'create_task', { projectSlug: 'home', text: 'Water plants', due: '2026-01-05', every: '3 days!', tags: ['habit'] });
  await call(client, 'update_task', { projectSlug: 'home', taskId: task.id, status: 'done' });
  const [next, done] = getProject(s.ws, 'home').tasks;
  assert.equal(getProject(s.ws, 'home').tasks.length, 2);
  assert.deepEqual([done.id, done.status, next.status, next.every], [task.id, 'done', 'todo', '3 days!']);
  assert.ok(next.series && next.series === done.series);
  assert.match(await callError(client, 'update_task', { projectSlug: 'home', taskId: next.id, every: 'fortnight' }), /every must be a rule/);
});

test('an assistant working from an old version is told to read again (milestone 22)', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Home' });
  const task = createTask(s.ws, 'home', { text: 'Paint', description: 'white' });
  const hidden = createTask(s.ws, 'home', { text: 'Secret', tags: ['private'] });
  const client = await connect(s);
  type Versioned = { version: string; tasks: { id: string; version: string }[] };

  const project = await call<Versioned>(client, 'get_project', { slug: 'home' });
  const seen = project.tasks[0].version;
  const target = { projectSlug: 'home', taskId: task.id };
  const updated = await call<{ version: string }>(client, 'update_task', { ...target, description: 'blue', expectedVersion: seen });
  assert.match(await callError(client, 'update_task', { ...target, description: 'red', expectedVersion: seen }), /Read it again/);
  assert.equal(getProject(s.ws, 'home').tasks[0].description, 'blue');
  // What an update returns works for the next one.
  await call(client, 'update_task', { ...target, description: 'red', expectedVersion: updated.version });
  await call(client, 'update_project', { slug: 'home', description: 'x', expectedVersion: project.version });

  const note = await call<{ slug: string }>(client, 'create_note', { title: 'N', body: 'one' });
  const read = await call<{ version: string }>(client, 'get_note', { slug: note.slug });
  const edited = await call<{ version: string }>(client, 'update_note', { slug: note.slug, body: 'two', expectedVersion: read.version });
  assert.match(await callError(client, 'update_note', { slug: note.slug, body: 'three', expectedVersion: read.version }), /Read it again/);
  await call(client, 'update_note', { slug: note.slug, tags: ['private'], expectedVersion: edited.version });

  // A day not written yet has a version too, and one with a hidden link still matches.
  const date = '2027-01-01';
  const empty = await call<{ version: string }>(client, 'get_journal_entry', { date });
  linkTask(s.ws, '2027', date, hidden.id);
  assert.match(await callError(client, 'upsert_journal_entry', { date, body: 'b', expectedVersion: empty.version }), /Read it again/);
  const day = await call<{ version: string }>(client, 'get_journal_entry', { date });
  await call(client, 'upsert_journal_entry', { date, body: 'b', linkedTasks: [task.id], expectedVersion: day.version });
  assert.deepEqual(getJournalEntry(s.ws, '2027', date).frontmatter.linkedTasks, [task.id, hidden.id]);

  const { memory } = await call<{ memory: { slug: string } }>(client, 'remember', { type: 'fact', description: 'Has a cat' });
  const known = await call<{ version: string }>(client, 'get_memory', { slug: memory.slug });
  await call(client, 'update_memory', { slug: memory.slug, body: 'Named Miu', expectedVersion: known.version });
  assert.match(await callError(client, 'update_memory', { slug: memory.slug, body: 'x', expectedVersion: known.version }), /Read it again/);
  const proposer = await connect(s, 'propose');
  assert.match(await callError(proposer, 'update_memory', { slug: memory.slug, body: 'x', expectedVersion: known.version }), /Read it again/);
});
