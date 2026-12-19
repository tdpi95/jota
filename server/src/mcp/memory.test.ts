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
import { putJournalEntry } from '../services/journal.js';
import { approveMemory, createMemory, listMemories, rejectMemory } from '../services/memory.js';
import { createNote } from '../services/notes.js';
import { createProject } from '../services/projects.js';
import { buildBriefing } from '../services/recall.js';
import { createTask } from '../services/tasks.js';
import { addWorkspace } from '../services/workspaces.js';
import { MCP_INSTRUCTIONS, parseMcpScope, registerTools, type McpScope } from './tools.js';

// Milestone 44: memory tools, recall, MCP privacy and JOTA_MCP_SCOPE, through
// a real MCP client like tools.test.ts.

interface Setup {
  homeDir: string;
  ws: string;
}

function setup(): Setup {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-mem-home-'));
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jota-mem-ws-')), 'vault');
  addWorkspace({ path: ws, name: 'Vault' }, homeDir);
  return { homeDir, ws };
}

async function connect(s: Setup, scope?: McpScope, clientName = 'Claude Code'): Promise<Client> {
  const server = new McpServer({ name: 'jota-test', version: '0.0.0' }, { instructions: MCP_INSTRUCTIONS });
  registerTools(server, { path: s.ws, id: null }, { homeDir: s.homeDir, scope });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: clientName, version: '1.0.0' });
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

const USER = { source: 'user', origin: 'api' };

test('the server sends instructions telling the assistant to recall first and remember durable facts', async () => {
  const client = await connect(setup());
  const instructions = client.getInstructions() ?? '';
  assert.match(instructions, /call `recall`/);
  assert.match(instructions, /`remember`/);
  assert.match(instructions, /Never store passwords/);
});

test('remember writes memory/<slug>.md with the client as source, commits [mcp:remember], and recall lists it', async () => {
  const s = setup();
  const client = await connect(s);
  const result = await call<{ created: boolean; memory: { slug: string } }>(client, 'remember', {
    type: 'preference',
    description: 'Prefers short answers with one recommendation',
    body: 'Said so after a long comparison table.',
    tags: ['communication'],
  });
  assert.equal(result.created, true);
  const slug = result.memory.slug;
  assert.equal(slug, 'prefers-short-answers-with-one-recommendation');

  const file = fs.readFileSync(path.join(s.ws, 'memory', `${slug}.md`), 'utf8');
  assert.match(file, /^type: preference$/m);
  assert.match(file, /^source: claude-code$/m);
  assert.match(file, /^status: active$/m);
  assert.match(getHistory(s.ws)[0].message, /^\[mcp:remember\] remember prefers-short-answers/);

  const briefing = await call<{ memories: { slug: string; type: string; description: string }[]; more: string }>(client, 'recall');
  assert.deepEqual(briefing.memories, [{ slug, type: 'preference', description: 'Prefers short answers with one recommendation' }]);
  assert.match(briefing.more, /recall with a query/);
});

test('a Vietnamese description gets an ASCII slug', async () => {
  const s = setup();
  const client = await connect(s);
  const result = await call<{ memory: { slug: string } }>(client, 'remember', { type: 'profile', description: 'Đang sống ở Thành phố Hồ Chí Minh' });
  assert.equal(result.memory.slug, 'dang-song-o-thanh-pho-ho-chi-minh');
});

test('remember returns related memories instead of a near-copy, and writes it with force', async () => {
  const s = setup();
  const client = await connect(s);
  await call(client, 'remember', { type: 'preference', description: 'Prefers TypeScript over JavaScript for new projects' });
  const again = await call<{ created: boolean; related: { slug: string }[]; message: string }>(client, 'remember', {
    type: 'preference',
    description: 'Prefers TypeScript for new projects',
  });
  assert.equal(again.created, false);
  assert.deepEqual(again.related.map((m) => m.slug), ['prefers-typescript-over-javascript-for-new-projects']);
  assert.match(again.message, /update_memory/);
  assert.equal(fs.readdirSync(path.join(s.ws, 'memory')).length, 1);

  const forced = await call<{ created: boolean }>(client, 'remember', {
    type: 'preference',
    description: 'Prefers TypeScript for new projects',
    force: true,
  });
  assert.equal(forced.created, true);
  assert.equal(fs.readdirSync(path.join(s.ws, 'memory')).length, 2);

  // An unrelated fact goes straight through.
  const other = await call<{ created: boolean }>(client, 'remember', { type: 'fact', description: 'Has a cat named Miso' });
  assert.equal(other.created, true);
});

test('remember refuses anything that looks like a secret, in the description or the body', async () => {
  const s = setup();
  const client = await connect(s);
  // Token-shaped samples are built at runtime so no real-looking secret sits in the source.
  const openAiKey = ['sk', 'abcd'.repeat(6)].join('-');
  const githubToken = ['gh' + 'p', 'a1B2'.repeat(9)].join('_');
  assert.match(
    await callError(client, 'remember', { type: 'reference', description: `OpenAI key ${openAiKey}` }),
    /secrets are never stored/,
  );
  assert.match(
    await callError(client, 'remember', { type: 'reference', description: 'GitHub access', body: `token ${githubToken}` }),
    /secrets are never stored/,
  );
  assert.match(
    await callError(client, 'remember', { type: 'reference', description: 'Staging database login', body: 'password: hunter2hunter2' }),
    /secrets are never stored/,
  );
  assert.equal(fs.existsSync(path.join(s.ws, 'memory')), false);
  // Saying where a secret lives is fine.
  await call(client, 'remember', { type: 'reference', description: 'The staging DB password is in 1Password' });
});

test('a superseded or expired memory drops out of recall but keeps its file; get_memory says why', async () => {
  const s = setup();
  const client = await connect(s);
  const old = await call<{ memory: { slug: string } }>(client, 'remember', { type: 'fact', description: 'Works at Acme as a backend engineer' });
  const newer = await call<{ memory: { slug: string } }>(client, 'remember', {
    type: 'fact',
    description: 'Works at Globex as a staff engineer',
    supersedes: old.memory.slug,
  });
  await call(client, 'remember', { type: 'fact', description: 'On parental leave', validUntil: '2020-01-31' });

  const briefing = await call<{ memories: { slug: string }[] }>(client, 'recall');
  assert.deepEqual(briefing.memories.map((m) => m.slug), [newer.memory.slug]);
  assert.ok(fs.existsSync(path.join(s.ws, 'memory', `${old.memory.slug}.md`)));

  const oldState = await call<{ recallable: boolean; supersededBy: string }>(client, 'get_memory', { slug: old.memory.slug });
  assert.equal(oldState.recallable, false);
  assert.equal(oldState.supersededBy, newer.memory.slug);
  const expired = await call<{ recallable: boolean; expired: boolean }>(client, 'get_memory', { slug: 'on-parental-leave' });
  assert.deepEqual([expired.recallable, expired.expired], [false, true]);

  const listed = await call<{ slug: string; recallable: boolean }[]>(client, 'list_memories', { type: 'fact' });
  assert.equal(listed.length, 3);
});

test('update_memory edits in place and forget deletes (the file is back after a git revert)', async () => {
  const s = setup();
  const client = await connect(s);
  const { memory } = await call<{ memory: { slug: string } }>(client, 'remember', { type: 'decision', description: 'Uses Postgres for the side project' });
  const updated = await call<{ slug: string; frontmatter: { description: string; updated: string; created: string } }>(client, 'update_memory', {
    slug: memory.slug,
    description: 'Uses Postgres 17 for the side project',
  });
  assert.equal(updated.slug, memory.slug);
  assert.equal(updated.frontmatter.description, 'Uses Postgres 17 for the side project');
  assert.match(getHistory(s.ws)[0].message, /^\[mcp:update_memory\] update_memory /);

  await call(client, 'forget', { slug: memory.slug });
  assert.equal(fs.existsSync(path.join(s.ws, 'memory', `${memory.slug}.md`)), false);
  assert.match(getHistory(s.ws)[0].message, /^\[mcp:forget\] forget /);
  assert.match(await callError(client, 'get_memory', { slug: memory.slug }), /no memory with slug/);
});

test('recall with a query puts memories first, with their full body, and leaves out non-recallable ones', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Garden' });
  createTask(s.ws, 'garden', { text: 'Buy tomato seeds' });
  createMemory(s.ws, { type: 'preference', description: 'Grows tomatoes every spring', body: 'Prefers cherry tomatoes.\n' }, USER);
  createMemory(s.ws, { type: 'fact', description: 'Old tomato note', validUntil: '2020-01-01' }, USER, { force: true });
  const client = await connect(s);

  const hits = await call<{ type: string; memory?: { slug: string }; body?: string }[]>(client, 'recall', { query: 'tomato' });
  assert.deepEqual(hits.map((h) => h.type), ['memory', 'task']);
  assert.equal(hits[0].memory?.slug, 'grows-tomatoes-every-spring');
  assert.equal(hits[0].body, 'Prefers cherry tomatoes.\n');

  const search = await call<{ type: string }[]>(client, 'search_everything', { query: 'tomato', types: ['memory'] });
  assert.equal(search.length, 1);
});

test('the briefing has projects, today\'s tasks and recent journal days, and trims to its cap saying what it left out', () => {
  const s = setup();
  createProject(s.ws, { name: 'Work' });
  createTask(s.ws, 'work', { text: 'Ship the release', due: '2020-01-01' });
  createTask(s.ws, 'work', { text: 'Someday task' });
  putJournalEntry(s.ws, '2020', '2020-03-04', { body: '# Quiet day\nRead a book.' });
  for (let i = 0; i < 40; i++) {
    createMemory(s.ws, { type: i % 2 ? 'fact' : 'preference', description: `Remembered thing number ${i} about xylophones${i}` }, USER, { force: true });
  }
  const privacy = { excludedProjects: new Set<string>() };

  const full = buildBriefing(s.ws, privacy);
  assert.equal(full.memories.length, 40);
  assert.equal(full.memories[0].type, 'preference');
  assert.deepEqual(full.projects.map((p) => p.slug), ['work']);
  assert.deepEqual(full.tasks.dueOrOverdue.map((t) => t.text), ['Ship the release']);
  assert.equal(full.tasks.otherOpenCount, 1);
  assert.deepEqual(full.journal, [{ date: '2020-03-04', firstLine: 'Quiet day' }]);
  assert.equal(full.omitted, undefined);

  const small = buildBriefing(s.ws, privacy, 2500);
  assert.ok(JSON.stringify(small).length <= 2500, `briefing is ${JSON.stringify(small).length} chars`);
  assert.equal(small.journal.length, 0);
  assert.equal(small.omitted?.journal, 1);
  assert.ok((small.omitted?.memories ?? 0) > 0);
  // Facts go before preferences.
  assert.ok(small.memories.every((m) => m.type === 'preference'));
});

test('read scope registers no write tools; propose adds only the memory writes', async () => {
  const s = setup();
  const names = async (scope: McpScope) => (await (await connect(s, scope)).listTools()).tools.map((t) => t.name).sort();
  const read = await names('read');
  assert.ok(read.includes('recall') && read.includes('get_memory') && read.includes('search_everything'));
  for (const w of ['remember', 'update_memory', 'forget', 'create_task', 'update_note', 'upsert_journal_entry']) assert.ok(!read.includes(w), w);
  const propose = await names('propose');
  assert.deepEqual(propose.filter((n) => !read.includes(n)), ['forget', 'remember', 'update_memory']);
  assert.ok((await names('write')).includes('create_task'));

  assert.equal(parseMcpScope(undefined), 'write');
  assert.equal(parseMcpScope(' Propose '), 'propose');
  assert.throws(() => parseMcpScope('admin'), /JOTA_MCP_SCOPE/);
});

test('under propose scope, writes wait as pending proposals until approved in the app', async () => {
  const s = setup();
  const existing = createMemory(s.ws, { type: 'fact', description: 'Lives in Da Nang' }, USER);
  assert.ok(existing.created);
  const client = await connect(s, 'propose');

  const proposed = await call<{ created: boolean; pending: boolean; memory: { slug: string; frontmatter: { status: string } } }>(client, 'remember', {
    type: 'preference',
    description: 'Likes meetings before noon',
  });
  assert.equal(proposed.pending, true);
  assert.equal(proposed.memory.frontmatter.status, 'pending');
  let briefing = await call<{ memories: { slug: string }[] }>(client, 'recall');
  assert.deepEqual(briefing.memories.map((m) => m.slug), ['lives-in-da-nang']);

  approveMemory(s.ws, proposed.memory.slug);
  briefing = await call<{ memories: { slug: string }[] }>(client, 'recall');
  assert.deepEqual(briefing.memories.map((m) => m.slug).sort(), ['likes-meetings-before-noon', 'lives-in-da-nang']);

  // An update is a pending copy that supersedes the original once approved.
  const update = await call<{ pending: boolean; memory: { slug: string; frontmatter: { supersedes: string } } }>(client, 'update_memory', {
    slug: 'lives-in-da-nang',
    description: 'Lives in Hoi An',
  });
  assert.equal(update.memory.frontmatter.supersedes, 'lives-in-da-nang');
  assert.match(fs.readFileSync(path.join(s.ws, 'memory', 'lives-in-da-nang.md'), 'utf8'), /description: Lives in Da Nang/);
  approveMemory(s.ws, update.memory.slug);
  briefing = await call<{ memories: { slug: string }[] }>(client, 'recall');
  assert.ok(!briefing.memories.some((m) => m.slug === 'lives-in-da-nang'));
  assert.ok(briefing.memories.some((m) => m.slug === 'lives-in-hoi-an'));

  // A forget is a marker; rejecting it changes nothing, approving deletes both.
  const forget1 = await call<{ memory: { slug: string } }>(client, 'forget', { slug: 'likes-meetings-before-noon' });
  rejectMemory(s.ws, forget1.memory.slug);
  assert.ok(fs.existsSync(path.join(s.ws, 'memory', 'likes-meetings-before-noon.md')));
  assert.ok(!fs.existsSync(path.join(s.ws, 'memory', `${forget1.memory.slug}.md`)));
  const forget2 = await call<{ memory: { slug: string } }>(client, 'forget', { slug: 'likes-meetings-before-noon' });
  assert.equal(approveMemory(s.ws, forget2.memory.slug), null);
  assert.ok(!fs.existsSync(path.join(s.ws, 'memory', 'likes-meetings-before-noon.md')));
  assert.ok(!fs.existsSync(path.join(s.ws, 'memory', `${forget2.memory.slug}.md`)));
  assert.match(getHistory(s.ws)[0].message, /^\[api\] approve_forget likes-meetings-before-noon/);

  assert.deepEqual(listMemories(s.ws, { status: 'pending' }), []);
});

test('#private items and excluded projects are invisible to every MCP read and untouchable by MCP writes', async () => {
  const s = setup();
  createProject(s.ws, { name: 'Public' });
  createProject(s.ws, { name: 'Health' });
  const visibleTask = createTask(s.ws, 'public', { text: 'Water the plants zebra', due: '2020-01-01' });
  const privateTask = createTask(s.ws, 'public', { text: 'See the therapist zebra', tags: ['private'], due: '2020-01-01' });
  const excludedTask = createTask(s.ws, 'health', { text: 'Blood test zebra', due: '2020-01-01' });
  createNote(s.ws, { title: 'Open note', body: `zebra links [[Secret diary]] and [[${privateTask.id}]]` });
  createNote(s.ws, { title: 'Secret diary', tags: ['private'], body: 'zebra [[Open note]]' });
  putJournalEntry(s.ws, '2020', '2020-05-01', { body: 'zebra day', tags: ['private'], linkedTasks: [visibleTask.id] });
  putJournalEntry(s.ws, '2020', '2020-05-02', { body: 'zebra public day', linkedTasks: [visibleTask.id, privateTask.id] });
  createMemory(s.ws, { type: 'fact', description: 'Allergic to zebra pollen', tags: ['private'] }, USER);
  createMemory(s.ws, { type: 'fact', description: 'Owns a zebra-striped bike' }, USER);

  const registry = readRegistry(s.homeDir);
  registry.workspaces[0].mcpExcludedProjects = ['health'];
  writeRegistry(registry, s.homeDir);

  const client = await connect(s);
  const ids = (tasks: { id: string }[]) => tasks.map((t) => t.id).sort();

  // Tasks and projects
  assert.deepEqual((await call<{ slug: string }[]>(client, 'list_projects')).map((p) => p.slug), ['public']);
  assert.deepEqual(ids((await call<{ tasks: { id: string }[] }>(client, 'get_project', { slug: 'public' })).tasks), [visibleTask.id]);
  assert.match(await callError(client, 'get_project', { slug: 'health' }), /no project with slug "health"/);
  assert.deepEqual(ids(await call<{ id: string }[]>(client, 'search_tasks', { query: 'zebra' })), [visibleTask.id]);
  assert.deepEqual(ids(await call<{ id: string }[]>(client, 'list_open_tasks')), [visibleTask.id]);
  const summary = await call<{ totalCount: number; overdueCount: number }>(client, 'get_task_summary');
  assert.deepEqual([summary.totalCount, summary.overdueCount], [1, 1]);
  assert.match(await callError(client, 'get_task_summary', { projectSlug: 'health' }), /no project/);

  // Notes, journal, memories
  assert.deepEqual((await call<{ slug: string }[]>(client, 'list_notes')).map((n) => n.slug), ['open-note']);
  assert.deepEqual(await call<unknown[]>(client, 'list_notes', { query: 'secret' }), []);
  assert.match(await callError(client, 'get_note', { slug: 'secret-diary' }), /no note with slug "secret-diary"$/);
  assert.match(await callError(client, 'get_journal_entry', { date: '2020-05-01' }), /no journal entry/);
  const day2 = await call<{ frontmatter: { linkedTasks: string[] } }>(client, 'get_journal_entry', { date: '2020-05-02' });
  assert.deepEqual(day2.frontmatter.linkedTasks, [visibleTask.id]);
  assert.deepEqual((await call<{ slug: string }[]>(client, 'list_memories')).map((m) => m.slug), ['owns-a-zebra-striped-bike']);
  assert.match(await callError(client, 'get_memory', { slug: 'allergic-to-zebra-pollen' }), /no memory/);

  // Search, recall, backlinks
  const results = await call<{ type: string; task?: { id: string }; note?: { slug: string }; date: string; memory?: { slug: string } }[]>(
    client,
    'search_everything',
    { query: 'zebra' },
  );
  assert.deepEqual(
    results.map((r) => r.task?.id ?? r.note?.slug ?? r.memory?.slug ?? `${r.type}:${r.date}`).sort(),
    ['journal:2020-05-02', 'open-note', 'owns-a-zebra-striped-bike', visibleTask.id].sort(),
  );
  const recalled = await call<{ type: string }[]>(client, 'recall', { query: 'zebra' });
  assert.equal(recalled.length, 4);
  const briefing = await call<{ memories: { slug: string }[]; projects: { slug: string }[]; tasks: { dueOrOverdue: { id: string }[] }; journal: { date: string }[] }>(
    client,
    'recall',
  );
  assert.deepEqual(briefing.memories.map((m) => m.slug), ['owns-a-zebra-striped-bike']);
  assert.deepEqual(briefing.projects.map((p) => p.slug), ['public']);
  assert.deepEqual(ids(briefing.tasks.dueOrOverdue), [visibleTask.id]);
  assert.deepEqual(briefing.journal.map((j) => j.date), ['2020-05-02']);
  assert.deepEqual(await call<unknown[]>(client, 'get_backlinks', { kind: 'note', id: 'open-note' }), []);
  assert.match(await callError(client, 'get_backlinks', { kind: 'note', id: 'secret-diary' }), /no note/);
  assert.match(await callError(client, 'get_backlinks', { kind: 'task', id: privateTask.id }), /no task/);

  // Writes
  assert.match(await callError(client, 'update_task', { projectSlug: 'public', taskId: privateTask.id, text: 'x' }), /no task/);
  assert.match(await callError(client, 'create_task', { projectSlug: 'health', text: 'x' }), /no project/);
  assert.match(await callError(client, 'update_project', { slug: 'health', name: 'x' }), /no project/);
  assert.match(await callError(client, 'update_note', { slug: 'secret-diary', body: 'x' }), /no note/);
  assert.match(await callError(client, 'delete_note', { slug: 'secret-diary' }), /no note/);
  assert.match(await callError(client, 'upsert_journal_entry', { date: '2020-05-01', body: 'x' }), /not available to agents/);
  assert.match(await callError(client, 'link_task_to_journal', { date: '2020-05-02', taskId: excludedTask.id }), /no task/);
  assert.match(await callError(client, 'forget', { slug: 'allergic-to-zebra-pollen' }), /no memory/);

  // Rewriting a day's links keeps the hidden ones.
  await call(client, 'upsert_journal_entry', { date: '2020-05-02', linkedTasks: [] });
  const raw = fs.readFileSync(path.join(s.ws, 'journal', '2020', '2020-05-02.md'), 'utf8');
  assert.ok(raw.includes(privateTask.id) && !raw.includes(visibleTask.id));

  // "Did you mean" never names a hidden item.
  const hint = await callError(client, 'get_note', { slug: 'secret-diar' });
  assert.ok(!hint.includes('secret-diary'), hint);
  const projectHint = await callError(client, 'get_project', { slug: 'healt' });
  assert.ok(!projectHint.includes('health'), projectHint);

  // The app itself still sees everything.
  assert.equal(listMemories(s.ws).length, 2);
});
