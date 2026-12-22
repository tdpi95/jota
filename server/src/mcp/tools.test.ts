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
import { ensureGitRepo, readRegistry } from '../lib/workspaces.js';
import { addWorkspace, renameWorkspace } from '../services/workspaces.js';
import { registerTools } from './tools.js';

// Exercises the MCP server through a real MCP client (an in-process SDK
// Client over InMemoryTransport, not curl) — mirrors PLAN.md milestone 10's
// verify step: create/update via tool calls, confirm files/git history match
// what the REST API would have produced, and that a revert cleanly undoes
// an agent-made change.

function scratchWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-mcp-'));
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
  ensureGitRepo(dir);
  return dir;
}

/** `homeDir` defaults to a fresh scratch $HOME so nothing here ever reads the
 * real ~/.jota/config.json. `id` marks the default as a registered workspace. */
async function connectedClient(
  workspacePath: string,
  opts: { id?: string; homeDir?: string } = {},
): Promise<Client> {
  const server = new McpServer({ name: 'jota-test', version: '0.0.0' });
  registerTools(
    server,
    { path: workspacePath, id: opts.id ?? null },
    { homeDir: opts.homeDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'jota-mcp-home-')) },
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

function expectOk<T>(result: CallToolResult): T {
  assert.notEqual(result.isError, true, `expected a successful tool result, got: ${JSON.stringify(result.content)}`);
  const [first] = result.content;
  assert.ok(first && first.type === 'text');
  return JSON.parse(first.text) as T;
}

function expectError(result: CallToolResult): string {
  assert.equal(result.isError, true);
  const [first] = result.content;
  assert.ok(first && first.type === 'text');
  return first.text;
}

test('the tool list matches PLAN.md\'s MCP tool set', async () => {
  const client = await connectedClient(scratchWorkspace());
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [
      'create_note',
      'create_project',
      'create_task',
      'delete_note',
      'delete_task',
      'forget',
      'get_backlinks',
      'get_journal_entry',
      'get_memory',
      'get_note',
      'get_project',
      'get_task_summary',
      'get_schedule',
      'get_today',
      'link_task_to_journal',
      'list_memories',
      'list_notes',
      'list_workspaces',
      'list_open_tasks',
      'list_projects',
      'move_task',
      'recall',
      'remember',
      'search_everything',
      'search_tasks',
      'set_daily_plan',
      'unlink_task_from_journal',
      'update_memory',
      'update_note',
      'update_project',
      'update_task',
      'upsert_journal_entry',
    ].sort(),
  );
});

test('create_project and create_task write real files, index, and commit as [mcp:<tool>]', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);

  const project = expectOk<{ slug: string; frontmatter: { color: string } }>(
    await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } }) as CallToolResult,
  );
  assert.equal(project.slug, 'website-redesign');

  const task = expectOk<{ id: string; status: string }>(
    await client.callTool({
      name: 'create_task',
      arguments: { projectSlug: 'website-redesign', text: 'Draft homepage copy', tags: ['content'] },
    }) as CallToolResult,
  );
  assert.equal(task.status, 'todo');

  const onDisk = fs.readFileSync(path.join(ws, 'projects', 'website-redesign.md'), 'utf8');
  assert.match(onDisk, new RegExp(`id:${task.id}`));

  const history = getHistory(ws);
  assert.equal(history[0].message, `[mcp:create_task] create_task ${task.id} (website-redesign)`);
  assert.equal(history[1].message, '[mcp:create_project] create_project website-redesign');
});

test('update_task drives the doing-timer transition exactly as the REST API would', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });
  const task = expectOk<{ id: string }>(
    (await client.callTool({
      name: 'create_task',
      arguments: { projectSlug: 'website-redesign', text: 'Draft homepage copy' },
    })) as CallToolResult,
  );

  const doing = expectOk<{ status: string; doingSince: string | null }>(
    (await client.callTool({
      name: 'update_task',
      arguments: { projectSlug: 'website-redesign', taskId: task.id, status: 'doing' },
    })) as CallToolResult,
  );
  assert.equal(doing.status, 'doing');
  assert.ok(doing.doingSince);

  const onDisk = fs.readFileSync(path.join(ws, 'projects', 'website-redesign.md'), 'utf8');
  assert.match(onDisk, /@doingSince\(/);
  assert.equal(getHistory(ws)[0].message, `[mcp:update_task] update_task ${task.id} status todo→doing (website-redesign)`);
});

test('create_task/update_task pass checklist items through to the file and back', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });

  const task = expectOk<{ id: string; checklist: { text: string; done: boolean }[] }>(
    (await client.callTool({
      name: 'create_task',
      arguments: {
        projectSlug: 'website-redesign',
        text: 'Draft homepage copy',
        checklist: [{ text: 'Get sign-off', done: false }],
      },
    })) as CallToolResult,
  );
  assert.deepEqual(task.checklist, [{ text: 'Get sign-off', done: false }]);

  const onDisk = fs.readFileSync(path.join(ws, 'projects', 'website-redesign.md'), 'utf8');
  assert.match(onDisk, /- \[ \] Get sign-off/);

  const updated = expectOk<{ checklist: { text: string; done: boolean }[] }>(
    (await client.callTool({
      name: 'update_task',
      arguments: {
        projectSlug: 'website-redesign',
        taskId: task.id,
        checklist: [
          { text: 'Get sign-off', done: true },
          { text: 'Write final copy', done: false },
        ],
      },
    })) as CallToolResult,
  );
  assert.deepEqual(updated.checklist, [
    { text: 'Get sign-off', done: true },
    { text: 'Write final copy', done: false },
  ]);
});

test('journal linking round-trips through link/get/unlink and matches file content', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });
  const task = expectOk<{ id: string }>(
    (await client.callTool({
      name: 'create_task',
      arguments: { projectSlug: 'website-redesign', text: 'Draft homepage copy' },
    })) as CallToolResult,
  );

  const linked = expectOk<{ frontmatter: { linkedTasks: string[] } }>(
    (await client.callTool({
      name: 'link_task_to_journal',
      arguments: { date: '2026-09-10', taskId: task.id },
    })) as CallToolResult,
  );
  assert.deepEqual(linked.frontmatter.linkedTasks, [task.id]);

  const entry = expectOk<{ frontmatter: { linkedTasks: string[] } }>(
    (await client.callTool({ name: 'get_journal_entry', arguments: { date: '2026-09-10' } })) as CallToolResult,
  );
  assert.deepEqual(entry.frontmatter.linkedTasks, [task.id]);

  const unlinked = expectOk<{ frontmatter: { linkedTasks: string[] } }>(
    (await client.callTool({
      name: 'unlink_task_from_journal',
      arguments: { date: '2026-09-10', taskId: task.id },
    })) as CallToolResult,
  );
  assert.deepEqual(unlinked.frontmatter.linkedTasks, []);
  assert.equal(getHistory(ws)[0].message, `[mcp:unlink_task_from_journal] unlink_task ${task.id} from 2026-09-10`);
});

test('get_task_summary returns structured aggregates, not prose', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });
  await client.callTool({ name: 'create_task', arguments: { projectSlug: 'website-redesign', text: 'A' } });
  await client.callTool({ name: 'create_task', arguments: { projectSlug: 'website-redesign', text: 'B' } });

  const summary = expectOk<{ totalCount: number; byStatus: Record<string, number>; byProject: { projectSlug: string; count: number }[] }>(
    (await client.callTool({ name: 'get_task_summary', arguments: {} })) as CallToolResult,
  );
  assert.equal(summary.totalCount, 2);
  assert.equal(summary.byStatus.todo, 2);
  assert.deepEqual(summary.byProject, [{ projectSlug: 'website-redesign', projectName: 'Website Redesign', count: 2 }]);
});

test('search_everything finds a phrase that exists only in a note/project body, or a journal body, not in any title/tag, and honors dateRange (milestone 25)', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);

  await client.callTool({
    name: 'create_note',
    arguments: { title: 'Vendor contacts', body: 'BankX support line and their subnet notes live here.' },
  });
  await client.callTool({
    name: 'upsert_journal_entry',
    arguments: { date: '2026-06-05', body: 'Debugging the BankX subnet issue.' },
  });
  await client.callTool({
    name: 'upsert_journal_entry',
    arguments: { date: '2026-07-20', body: 'More BankX subnet notes, later in the summer.' },
  });
  await client.callTool({
    name: 'create_project',
    arguments: { name: 'BankX Migration', description: 'Everything related to the BankX subnet cutover.' },
  });

  const all = expectOk<{ type: string; date: string }[]>(
    (await client.callTool({ name: 'search_everything', arguments: { query: 'subnet' } })) as CallToolResult,
  );
  assert.deepEqual(
    all.map((r) => r.type).sort(),
    ['journal', 'journal', 'note', 'project'],
  );

  const juneOnly = expectOk<{ type: string; date: string }[]>(
    (await client.callTool({
      name: 'search_everything',
      arguments: { query: 'subnet', dateRange: { from: '2026-06-01', to: '2026-06-30' } },
    })) as CallToolResult,
  );
  assert.equal(juneOnly.length, 1);
  assert.equal(juneOnly[0].type, 'journal');
  assert.equal(juneOnly[0].date, '2026-06-05');

  const notesOnly = expectOk<{ type: string }[]>(
    (await client.callTool({
      name: 'search_everything',
      arguments: { query: 'subnet', types: ['note'] },
    })) as CallToolResult,
  );
  assert.equal(notesOnly.length, 1);
  assert.equal(notesOnly[0].type, 'note');

  const projectsOnly = expectOk<{ type: string }[]>(
    (await client.callTool({
      name: 'search_everything',
      arguments: { query: 'subnet', types: ['project'] },
    })) as CallToolResult,
  );
  assert.equal(projectsOnly.length, 1);
  assert.equal(projectsOnly[0].type, 'project');
});

test('an unknown project slug returns a structured error with a did-you-mean hint, not a thrown protocol failure', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });

  const result = (await client.callTool({
    name: 'get_project',
    arguments: { slug: 'wbsite-redesign' },
  })) as CallToolResult;
  const message = expectError(result);
  assert.match(message, /no project with slug/);
  assert.match(message, /did you mean: website-redesign/);
});

test('an unwanted agent change can be cleanly reverted via the same git history the REST API uses', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  await client.callTool({ name: 'create_project', arguments: { name: 'Website Redesign' } });
  const task = expectOk<{ id: string }>(
    (await client.callTool({
      name: 'create_task',
      arguments: { projectSlug: 'website-redesign', text: 'Draft homepage copy' },
    })) as CallToolResult,
  );

  // The "unwanted" change: an agent marks the task done.
  const done = expectOk<{ status: string }>(
    (await client.callTool({
      name: 'update_task',
      arguments: { projectSlug: 'website-redesign', taskId: task.id, status: 'done' },
    })) as CallToolResult,
  );
  assert.equal(done.status, 'done');
  assert.match(fs.readFileSync(path.join(ws, 'projects', 'website-redesign.md'), 'utf8'), /- \[x\]/);

  // Revert it (the same lib/vaultGit.ts revertCommit routes/vault.ts's
  // POST /api/vault/revert/:commit calls) and confirm the file is back to
  // todo — the undo mechanism is independent of which front door (REST or
  // MCP) made the original change.
  const mostRecent = getHistory(ws)[0];
  assert.equal(mostRecent.message, `[mcp:update_task] update_task ${task.id} status todo→done (website-redesign)`);
  revertCommit(ws, mostRecent.hash);

  const onDisk = fs.readFileSync(path.join(ws, 'projects', 'website-redesign.md'), 'utf8');
  assert.match(onDisk, /- \[ \]/);
  assert.doesNotMatch(onDisk, /- \[x\]/);
});

test('note tools create/update/list/search/get/delete a real file, indexed and committed as [mcp:<tool>]', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);

  const created = expectOk<{ slug: string; frontmatter: { title: string; tags: string[] } }>(
    (await client.callTool({
      name: 'create_note',
      arguments: { title: 'Meeting notes', tags: ['work'], body: 'Discussed the roadmap.' },
    })) as CallToolResult,
  );
  assert.equal(created.slug, 'meeting-notes');
  assert.deepEqual(created.frontmatter.tags, ['work']);

  const onDisk = fs.readFileSync(path.join(ws, 'notes', 'meeting-notes.md'), 'utf8');
  assert.match(onDisk, /Discussed the roadmap\./);
  assert.equal(getHistory(ws)[0].message, '[mcp:create_note] create_note meeting-notes');

  // A same-titled second note gets a disambiguated slug rather than clobbering
  // the first (PLAN.md "Notes": titles collide far more often than project
  // names, so creation auto-suffixes instead of rejecting).
  const secondCreated = expectOk<{ slug: string }>(
    (await client.callTool({ name: 'create_note', arguments: { title: 'Meeting notes' } })) as CallToolResult,
  );
  assert.equal(secondCreated.slug, 'meeting-notes-2');

  const updated = expectOk<{ frontmatter: { title: string; updated: string } }>(
    (await client.callTool({
      name: 'update_note',
      arguments: { slug: 'meeting-notes', title: 'Meeting notes (Q4 kickoff)' },
    })) as CallToolResult,
  );
  assert.equal(updated.frontmatter.title, 'Meeting notes (Q4 kickoff)');
  // The slug/filename never changes on a plain title edit — only `newSlug`
  // (below) renames it.
  assert.ok(fs.existsSync(path.join(ws, 'notes', 'meeting-notes.md')));

  const renamed = expectOk<{ slug: string; frontmatter: { title: string } }>(
    (await client.callTool({
      name: 'update_note',
      arguments: { slug: 'meeting-notes', newSlug: 'q4-kickoff-notes' },
    })) as CallToolResult,
  );
  assert.equal(renamed.slug, 'q4-kickoff-notes');
  assert.equal(renamed.frontmatter.title, 'Meeting notes (Q4 kickoff)'); // untouched by the rename
  assert.ok(!fs.existsSync(path.join(ws, 'notes', 'meeting-notes.md')));
  assert.ok(fs.existsSync(path.join(ws, 'notes', 'q4-kickoff-notes.md')));
  assert.equal(getHistory(ws)[0].message, '[mcp:update_note] rename_note meeting-notes -> q4-kickoff-notes');

  const renameConflict = (await client.callTool({
    name: 'update_note',
    arguments: { slug: 'q4-kickoff-notes', newSlug: 'meeting-notes-2' },
  })) as CallToolResult;
  assert.match(expectError(renameConflict), /already exists/);

  const listed = expectOk<{ slug: string; title: string }[]>(
    (await client.callTool({ name: 'list_notes', arguments: {} })) as CallToolResult,
  );
  assert.deepEqual(
    listed.map((n) => n.slug).sort(),
    ['meeting-notes-2', 'q4-kickoff-notes'],
  );

  const searched = expectOk<{ slug: string }[]>(
    (await client.callTool({ name: 'list_notes', arguments: { query: 'kickoff' } })) as CallToolResult,
  );
  assert.deepEqual(searched.map((n) => n.slug), ['q4-kickoff-notes']);

  const fetched = expectOk<{ body: string }>(
    (await client.callTool({ name: 'get_note', arguments: { slug: 'q4-kickoff-notes' } })) as CallToolResult,
  );
  assert.match(fetched.body, /Discussed the roadmap\./);

  await client.callTool({ name: 'delete_note', arguments: { slug: 'q4-kickoff-notes' } });
  assert.ok(!fs.existsSync(path.join(ws, 'notes', 'q4-kickoff-notes.md')));
  assert.equal(getHistory(ws)[0].message, '[mcp:delete_note] delete_note q4-kickoff-notes');

  const afterDelete = (await client.callTool({ name: 'get_note', arguments: { slug: 'q4-kickoff-notes' } })) as CallToolResult;
  assert.match(expectError(afterDelete), /no note with slug "q4-kickoff-notes"/);
});

// Milestone 39 — one MCP server reaching every registered workspace through
// an optional per-call `workspace` argument.

function scratchDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Two registered workspaces in a scratch $HOME; "Alpha" is the server's
 * default, and "Beta" — added last — is what the app has open. */
async function twoWorkspaceClient() {
  const homeDir = scratchDir('jota-mcp-home-');
  const alpha = addWorkspace({ path: path.join(scratchDir('jota-mcp-ws-'), 'alpha'), name: 'Alpha' }, homeDir);
  const beta = addWorkspace({ path: path.join(scratchDir('jota-mcp-ws-'), 'beta'), name: 'Beta' }, homeDir);
  const client = await connectedClient(alpha.path, { id: alpha.id, homeDir });
  return { homeDir, alpha, beta, client };
}

test('every tool but list_workspaces takes an optional workspace argument', async () => {
  const client = await connectedClient(scratchWorkspace());
  const { tools } = await client.listTools();
  for (const tool of tools) {
    if (tool.name === 'list_workspaces') continue;
    const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    assert.ok(props.workspace, `${tool.name} has no workspace argument`);
    assert.ok(!(tool.inputSchema.required ?? []).includes('workspace'), `${tool.name} requires workspace`);
  }
});

test('list_workspaces lists every registered workspace and marks the default, not the one the app has open', async () => {
  const { alpha, beta, client } = await twoWorkspaceClient();
  const listed = expectOk<Array<{ id: string; name: string; path: string; isDefault: boolean }>>(
    (await client.callTool({ name: 'list_workspaces', arguments: {} })) as CallToolResult,
  );
  assert.deepEqual(
    listed.map((w) => [w.id, w.name, w.path, w.isDefault]),
    [
      [alpha.id, 'Alpha', alpha.path, true],
      [beta.id, 'Beta', beta.path, false],
    ],
  );
});

test('list_workspaces also shows an unregistered default folder (JOTA_WORKSPACE pointed outside the registry)', async () => {
  const ws = scratchWorkspace();
  const client = await connectedClient(ws);
  const listed = expectOk<Array<{ id: string | null; path: string; isDefault: boolean }>>(
    (await client.callTool({ name: 'list_workspaces', arguments: {} })) as CallToolResult,
  );
  assert.deepEqual(listed, [{ id: null, name: path.basename(ws), path: ws, isDefault: true }]);
});

test('a workspace named by name or id gets the write and the commit; the default and the app\'s active pointer are untouched', async () => {
  const { homeDir, alpha, beta, client } = await twoWorkspaceClient();

  expectOk((await client.callTool({ name: 'create_project', arguments: { name: 'Garden', workspace: 'beta' } })) as CallToolResult);
  expectOk(
    (await client.callTool({
      name: 'create_task',
      arguments: { projectSlug: 'garden', text: 'Plant tomatoes', workspace: beta.id },
    })) as CallToolResult,
  );
  expectOk((await client.callTool({ name: 'create_project', arguments: { name: 'Taxes' } })) as CallToolResult);

  assert.ok(fs.existsSync(path.join(beta.path, 'projects', 'garden.md')));
  assert.ok(!fs.existsSync(path.join(alpha.path, 'projects', 'garden.md')));
  assert.ok(fs.existsSync(path.join(alpha.path, 'projects', 'taxes.md')));
  assert.ok(!fs.existsSync(path.join(beta.path, 'projects', 'taxes.md')));
  assert.match(getHistory(beta.path)[0].message, /^\[mcp:create_task\] /);
  assert.match(getHistory(alpha.path)[0].message, /^\[mcp:create_project\] create_project taxes/);

  const betaProjects = expectOk<Array<{ slug: string }>>(
    (await client.callTool({ name: 'list_projects', arguments: { workspace: 'Beta' } })) as CallToolResult,
  );
  assert.deepEqual(betaProjects.map((p) => p.slug), ['garden']);

  assert.equal(readRegistry(homeDir).activeWorkspaceId, beta.id);
});

test('an unknown, ambiguous, or missing workspace is a structured error the agent can correct from', async () => {
  const { homeDir, beta, client } = await twoWorkspaceClient();

  const unknown = expectError(
    (await client.callTool({ name: 'list_projects', arguments: { workspace: 'Bet' } })) as CallToolResult,
  );
  assert.match(unknown, /no workspace "Bet", did you mean: "Beta"/);

  const twin = addWorkspace({ path: path.join(scratchDir('jota-mcp-ws-'), 'beta2'), name: 'beta' }, homeDir);
  const ambiguous = expectError(
    (await client.callTool({ name: 'list_projects', arguments: { workspace: 'Beta' } })) as CallToolResult,
  );
  assert.match(ambiguous, /more than one workspace is named "Beta" — pass its id instead/);
  assert.ok(ambiguous.includes(beta.id) && ambiguous.includes(twin.id));

  fs.rmSync(twin.path, { recursive: true, force: true });
  const missing = expectError(
    (await client.callTool({ name: 'list_projects', arguments: { workspace: twin.id } })) as CallToolResult,
  );
  assert.match(missing, /folder no longer exists/);
  assert.ok(!fs.existsSync(twin.path), 'a missing folder must not be re-created empty');
});

test('the default workspace follows a rename made in the app', async () => {
  const { homeDir, alpha, client } = await twoWorkspaceClient();
  const renamed = await renameWorkspace(alpha.id, { folderName: 'alpha-renamed' }, homeDir);
  assert.notEqual(renamed.path, alpha.path);

  expectOk((await client.callTool({ name: 'create_project', arguments: { name: 'After Rename' } })) as CallToolResult);
  assert.ok(fs.existsSync(path.join(renamed.path, 'projects', 'after-rename.md')));
  assert.ok(!fs.existsSync(alpha.path));
});
