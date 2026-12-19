import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { getHistory, revertCommit } from '../lib/vaultGit.js';
import { registerTools, type McpScope } from '../mcp/tools.js';
import { getActivity, parseActivityCommit } from './activity.js';
import { putJournalEntry } from './journal.js';
import { createProject } from './projects.js';
import { createTask } from './tasks.js';
import { addWorkspace } from './workspaces.js';

// Milestone 46 (PLAN.md "Activity feed"): the git log as a feed.

const raw = (subject: string, body = '', files: string[] = []) => ({ hash: 'a'.repeat(40), date: '2026-12-19T09:00:00+07:00', subject, body, files });

test('parses every subject form in use, old and new', () => {
  const app = parseActivityCommit(raw('[api] update_task t_1a2b3c status todo→done (work)', '', ['projects/work.md']));
  assert.equal(app.actor, 'you');
  assert.equal(app.action, 'update_task');
  assert.deepEqual(app.target, { kind: 'task', id: 't_1a2b3c', projectSlug: 'work' });

  const legacyMcp = parseActivityCommit(raw('[mcp:create_note] create_note groceries', '', ['notes/groceries.md']));
  assert.equal(legacyMcp.actor, 'assistant');
  assert.equal(legacyMcp.tool, 'create_note');
  assert.equal(legacyMcp.client, null, 'commits from before clients were recorded have none');
  assert.deepEqual(legacyMcp.target, { kind: 'note', id: 'groceries' });

  const withTrailer = parseActivityCommit(raw('[mcp:set_daily_plan] set_daily_plan 2026-12-19', 'Jota-Client: claude-code', ['journal/2026/2026-12-19.md']));
  assert.equal(withTrailer.client, 'claude-code');
  assert.deepEqual(withTrailer.target, { kind: 'journal', id: '2026-12-19' });

  const phase8 = parseActivityCommit(raw('[mcp:chatgpt:remember] remember likes-tea', '', ['memory/likes-tea.md']));
  assert.equal(phase8.client, 'chatgpt');
  assert.equal(phase8.tool, 'remember');
  assert.deepEqual(phase8.target, { kind: 'memory', id: 'likes-tea' });

  assert.equal(parseActivityCommit(raw('[reminder] reminder_fired t_1a2b3c (work)')).actor, 'jota');
  assert.equal(parseActivityCommit(raw('[system] initial commit')).actor, 'jota');

  const revert = parseActivityCommit(raw('Revert "[mcp:delete_task] delete_task t_9f9f9f (home)"', `This reverts commit ${'b'.repeat(40)}.`, ['projects/home.md']));
  assert.equal(revert.action, 'revert');
  assert.equal(revert.actor, 'you');
  assert.equal(revert.reverts, 'b'.repeat(40));
  assert.equal(revert.summary, 'delete_task t_9f9f9f (home)');
  assert.deepEqual(revert.target, { kind: 'task', id: 't_9f9f9f', projectSlug: 'home' });

  const merge = parseActivityCommit(raw("Merge remote-tracking branch 'origin/main'"));
  assert.equal(merge.actor, 'sync');
  assert.equal(merge.target, null);

  const manual = parseActivityCommit(raw('fixed a typo by hand', '', ['notes/a.md']));
  assert.equal(manual.actor, 'you');
  assert.equal(manual.origin, 'manual');
});

async function connect(ws: string, homeDir: string, clientName: string, scope?: McpScope): Promise<Client> {
  const server = new McpServer({ name: 'jota-test', version: '0.0.0' });
  registerTools(server, { path: ws, id: null }, { homeDir, scope });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: clientName, version: '1.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<void> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
}

test('the feed groups changes by who made them, names each assistant, and marks undone changes', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-activity-home-'));
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jota-activity-ws-')), 'vault');
  addWorkspace({ path: ws, name: 'Vault' }, homeDir);
  createProject(ws, { name: 'Work' });
  const task = createTask(ws, 'work', { text: 'Write the report' });

  const claude = await connect(ws, homeDir, 'Claude Code');
  const codex = await connect(ws, homeDir, 'codex');
  await call(claude, 'update_task', { projectSlug: 'work', taskId: task.id, status: 'doing' });
  await call(claude, 'set_daily_plan', { date: '2026-12-19', markdown: `- [[${task.id}]]` });
  await call(codex, 'create_note', { title: 'Meeting notes' });
  const proposer = await connect(ws, homeDir, 'codex', 'propose');
  await call(proposer, 'remember', { type: 'preference', description: 'Prefers mornings for deep work' });
  putJournalEntry(ws, '2026', '2026-12-19', { tags: ['work'] });

  // The trailer is in the body; the subject keeps its form.
  assert.equal(getHistory(ws, { limit: 6 }).find((c) => c.message.startsWith('[mcp:create_note]'))?.message, '[mcp:create_note] create_note meeting-notes');

  const noteCommit = getActivity(ws).items.find((i) => i.tool === 'create_note')!;
  revertCommit(ws, noteCommit.commit);

  const feed = getActivity(ws);
  assert.equal(feed.available, true);
  assert.deepEqual(feed.counts.assistants, [
    { client: 'claude-code', count: 2 },
    { client: 'codex', count: 2 },
  ]);
  // create_project, create_task, the journal tags, and the undo.
  assert.equal(feed.counts.you, 4);
  assert.equal(feed.pendingMemories, 1);

  const [undo] = feed.items;
  assert.equal(undo.action, 'revert');
  assert.equal(undo.reverts, noteCommit.commit);
  assert.equal(feed.items.find((i) => i.commit === noteCommit.commit)?.undoneBy, undo.commit);

  const update = feed.items.find((i) => i.tool === 'update_task')!;
  assert.equal(update.client, 'claude-code');
  assert.deepEqual(update.target, { kind: 'task', id: task.id, projectSlug: 'work' });

  const codexOnly = getActivity(ws, { actor: 'assistant', client: 'codex' });
  assert.deepEqual(codexOnly.items.map((i) => i.tool).sort(), ['create_note', 'remember']);
  assert.equal(getActivity(ws, { actor: 'assistant', limit: 1 }).items.length, 1);
  assert.equal(getActivity(ws, { since: new Date(Date.now() + 3_600_000).toISOString() }).items.length, 0);
  assert.throws(() => getActivity(ws, { since: 'yesterday-ish' }), /invalid since/);
});
