// MCP tool schemas + dispatch (PLAN.md "Agent access via MCP", milestone
// 10) — every tool is a thin wrapper over the exact same services/*.ts
// functions the REST routes call (CLAUDE.md: "both the REST API and the MCP
// tools must call these same functions"). Writes are tagged
// `mcp:<tool_name>` as the git commit origin (PLAN.md: "history always
// shows whether a human ... or an agent (and which tool) made a change").

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { HttpError } from '../lib/httpError.js';
import * as journalService from '../services/journal.js';
import * as linksService from '../services/links.js';
import * as noteService from '../services/notes.js';
import * as projectService from '../services/projects.js';
import * as searchService from '../services/search.js';
import * as taskService from '../services/tasks.js';

const TASK_STATUS = z.enum(['todo', 'doing', 'done']);
const TASK_PRIORITY = z.enum(['high', 'medium', 'low']);
const DATE = z.string().describe('YYYY-MM-DD');
const REMIND = z
  .string()
  .describe(
    "YYYY-MM-DDTHH:MM in the user's local time (no time zone). The Jota desktop app shows a notification then and removes the reminder. null clears it (update_task).",
  );
const CHECKLIST_ITEM = z.object({ text: z.string(), done: z.boolean() });
const CONTENT_TYPE = z.enum(['task', 'note', 'journal', 'project']);
// Milestone 31 ("Encryption") — agents only ever see ciphertext, and the
// services reject an MCP write that drops or alters an encrypted token.
const ENCRYPTED_BODY_NOTE =
  'Freeform markdown. An inline code span starting `jota-enc:` is user-encrypted text you cannot read — copy every ' +
  'such span into the new body byte-for-byte unchanged, or the write is rejected.';

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

/** Structured errors are returned to the model as tool results (`isError:
 * true`), not thrown — a thrown error would surface as a raw protocol
 * failure instead of something the agent can read and self-correct from
 * (PLAN.md: "errors are structured and returned to the model"). An
 * `HttpError`'s message already carries the useful detail (e.g. a project
 * "did you mean" hint); anything else is a genuine bug, so it's logged to
 * stderr (never stdout — that's the JSON-RPC channel) as well. */
function wrap<T>(fn: () => T): CallToolResult {
  try {
    return ok(fn());
  } catch (err) {
    if (err instanceof HttpError) return { content: [{ type: 'text', text: err.message }], isError: true };
    console.error('[mcp] tool call failed:', err);
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

function yearOf(date: string): string {
  return date.slice(0, 4);
}

/** Registers every tool against one fixed `workspacePath`, resolved once by
 * mcp/index.ts at process startup — never re-resolved per call, so the
 * target vault can't change mid-conversation (PLAN.md). */
export function registerTools(server: McpServer, workspacePath: string): void {
  server.registerTool(
    'create_task',
    {
      title: 'Create task',
      description: 'Creates a new task on an existing project.',
      inputSchema: {
        projectSlug: z.string().describe('The project the task belongs to — see list_projects.'),
        text: z.string().describe('The task title.'),
        due: z.string().optional().describe('YYYY-MM-DD due date.'),
        priority: TASK_PRIORITY.optional().describe('Omit for no priority.'),
        remind: REMIND.optional(),
        tags: z.array(z.string()).optional(),
        description: z.string().optional().describe('Free-text description.'),
        checklist: z.array(CHECKLIST_ITEM).optional().describe('Sub-task checklist items, in order.'),
      },
    },
    ({ projectSlug, text, due, priority, remind, tags, description, checklist }) =>
      wrap(() =>
        taskService.createTask(
          workspacePath,
          projectSlug,
          { text, due, priority, remind, tags, description, checklist },
          'mcp:create_task',
        ),
      ),
  );

  server.registerTool(
    'update_task',
    {
      title: 'Update task',
      description:
        "Updates a task's text/description/due/priority/remind/tags/checklist, or transitions its status. Moving to 'doing' starts the time " +
        "tracker; moving away from 'doing' automatically folds elapsed time into spentMinutes — there is no separate " +
        'start/stop tool. `checklist`, if given, replaces the whole sub-task list — read the task first (get_project/' +
        'search_tasks) to toggle/add/remove one item without losing the others.',
      inputSchema: {
        projectSlug: z.string(),
        taskId: z.string(),
        text: z.string().optional(),
        description: z.string().nullable().optional(),
        due: z.string().nullable().optional(),
        priority: TASK_PRIORITY.nullable().optional().describe('null clears the priority.'),
        remind: REMIND.nullable().optional(),
        tags: z.array(z.string()).optional(),
        checklist: z.array(CHECKLIST_ITEM).optional().describe('Full replacement of the sub-task checklist.'),
        status: TASK_STATUS.optional(),
      },
    },
    ({ projectSlug, taskId, text, description, due, priority, remind, tags, checklist, status }) =>
      wrap(() =>
        taskService.updateTask(
          workspacePath,
          projectSlug,
          taskId,
          { text, description, due, priority, remind, tags, checklist, status },
          'mcp:update_task',
        ),
      ),
  );

  server.registerTool(
    'delete_task',
    {
      title: 'Delete task',
      description: 'Permanently removes a task from its project.',
      inputSchema: { projectSlug: z.string(), taskId: z.string() },
    },
    ({ projectSlug, taskId }) =>
      wrap(() => {
        taskService.deleteTask(workspacePath, projectSlug, taskId, 'mcp:delete_task');
        return { deleted: taskId };
      }),
  );

  server.registerTool(
    'search_tasks',
    {
      title: 'Search tasks',
      description: 'Case-insensitive substring search over task text/description, across all projects.',
      inputSchema: { query: z.string() },
    },
    ({ query }) => wrap(() => taskService.searchTasks(workspacePath, query)),
  );

  server.registerTool(
    'list_open_tasks',
    {
      title: 'List open tasks',
      description: 'Every not-done (todo or doing) task across all projects, due-soonest first.',
      inputSchema: {},
    },
    () => wrap(() => taskService.listOpenTasks(workspacePath)),
  );

  server.registerTool(
    'create_project',
    {
      title: 'Create project',
      description:
        'Creates a new project. Color is auto-assigned from the palette if omitted. `group` organizes the project ' +
        'list/Dashboard filter — left out or blank, the project falls into "Default".',
      inputSchema: {
        name: z.string(),
        description: z.string().optional(),
        group: z.string().optional().describe('Left out or blank falls back to "Default". See list_projects for groups in use.'),
        color: z.string().optional().describe('Hex color, e.g. "#4f86f7". Auto-assigned if omitted.'),
      },
    },
    ({ name, description, group, color }) =>
      wrap(() => projectService.createProject(workspacePath, { name, description, group, color }, 'mcp:create_project')),
  );

  server.registerTool(
    'update_project',
    {
      title: 'Update project',
      description:
        "Updates a project's name/description/group/color/archived state. Fields left out keep their existing " +
        'value; an explicitly blank `group` resets it to "Default".',
      inputSchema: {
        slug: z.string(),
        name: z.string().optional(),
        description: z.string().optional(),
        group: z.string().optional(),
        color: z.string().optional(),
        archived: z.boolean().optional(),
      },
    },
    ({ slug, name, description, group, color, archived }) =>
      wrap(() => projectService.updateProject(workspacePath, slug, { name, description, group, color, archived }, 'mcp:update_project')),
  );

  server.registerTool(
    'list_projects',
    { title: 'List projects', description: 'Every project in the workspace, each with its tasks.', inputSchema: {} },
    () => wrap(() => projectService.listProjects(workspacePath)),
  );

  server.registerTool(
    'get_project',
    { title: 'Get project', description: 'One project by slug, with its tasks.', inputSchema: { slug: z.string() } },
    ({ slug }) => wrap(() => projectService.getProject(workspacePath, slug)),
  );

  server.registerTool(
    'upsert_journal_entry',
    {
      title: 'Upsert journal entry',
      description: "Creates or updates a day's journal entry. Fields left out keep their existing value.",
      inputSchema: {
        date: DATE,
        tags: z.array(z.string()).optional(),
        linkedTasks: z.array(z.string()).optional().describe('Full-replace list of linked task ids.'),
        body: z.string().optional().describe(ENCRYPTED_BODY_NOTE),
      },
    },
    ({ date, tags, linkedTasks, body }) =>
      wrap(() => journalService.putJournalEntry(workspacePath, yearOf(date), date, { tags, linkedTasks, body }, 'mcp:upsert_journal_entry')),
  );

  server.registerTool(
    'get_journal_entry',
    {
      title: 'Get journal entry',
      description: "One day's journal entry — returns empty defaults if that day has never been written.",
      inputSchema: { date: DATE },
    },
    ({ date }) => wrap(() => journalService.getJournalEntry(workspacePath, yearOf(date), date)),
  );

  server.registerTool(
    'link_task_to_journal',
    {
      title: 'Link task to journal',
      description: "Links a task to a day's journal entry. Idempotent; auto-creates the entry if it doesn't exist yet.",
      inputSchema: { date: DATE, taskId: z.string() },
    },
    ({ date, taskId }) => wrap(() => journalService.linkTask(workspacePath, yearOf(date), date, taskId, 'mcp:link_task_to_journal')),
  );

  server.registerTool(
    'unlink_task_from_journal',
    {
      title: 'Unlink task from journal',
      description: "Removes a task link from a day's journal entry. Idempotent.",
      inputSchema: { date: DATE, taskId: z.string() },
    },
    ({ date, taskId }) =>
      wrap(() => journalService.unlinkTask(workspacePath, yearOf(date), date, taskId, 'mcp:unlink_task_from_journal')),
  );

  server.registerTool(
    'get_task_summary',
    {
      title: 'Get task summary',
      description:
        'Structured counts/groupings of tasks (by status, by project, overdue count), optionally filtered by project, ' +
        'status, or date range. Returns data for you to narrate, not prose.',
      inputSchema: {
        projectSlug: z.string().optional(),
        status: TASK_STATUS.optional(),
        dateRange: z.object({ from: z.string().optional(), to: z.string().optional() }).optional(),
      },
    },
    ({ projectSlug, status, dateRange }) =>
      wrap(() => taskService.getTaskSummary(workspacePath, { projectSlug, status, from: dateRange?.from, to: dateRange?.to })),
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create note',
      description: 'Creates a new note. The filename slug is derived from the title once, at creation, and never changes.',
      inputSchema: {
        title: z.string(),
        tags: z.array(z.string()).optional(),
        body: z.string().optional().describe('Freeform markdown body.'),
      },
    },
    ({ title, tags, body }) => wrap(() => noteService.createNote(workspacePath, { title, tags, body }, 'mcp:create_note')),
  );

  server.registerTool(
    'update_note',
    {
      title: 'Update note',
      description:
        "Updates a note's title/tags/body. Fields left out keep their existing value. `newSlug` renames the note's " +
        "filename (the slug otherwise never changes after creation) — rejects with a conflict if a note with that " +
        'filename already exists, rather than picking a different one.',
      inputSchema: {
        slug: z.string(),
        title: z.string().optional(),
        tags: z.array(z.string()).optional(),
        body: z.string().optional().describe(ENCRYPTED_BODY_NOTE),
        newSlug: z.string().optional(),
      },
    },
    ({ slug, title, tags, body, newSlug }) =>
      wrap(() => noteService.updateNote(workspacePath, slug, { title, tags, body, newSlug }, 'mcp:update_note')),
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Delete note',
      description: 'Permanently removes a note.',
      inputSchema: { slug: z.string() },
    },
    ({ slug }) =>
      wrap(() => {
        noteService.deleteNote(workspacePath, slug, 'mcp:delete_note');
        return { deleted: slug };
      }),
  );

  server.registerTool(
    'get_note',
    { title: 'Get note', description: 'One note by slug, full body included.', inputSchema: { slug: z.string() } },
    ({ slug }) => wrap(() => noteService.getNote(workspacePath, slug)),
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description:
        "Every note's metadata (title, tags, created/updated), most-recently-updated first — no body, use get_note for " +
        'that. Pass `query` to instead do a case-insensitive substring search over title/tags (never body text).',
      inputSchema: { query: z.string().optional() },
    },
    ({ query }) => wrap(() => (query ? noteService.searchNotes(workspacePath, query) : noteService.listNotes(workspacePath))),
  );

  server.registerTool(
    'search_everything',
    {
      title: 'Search everything',
      description:
        'Full-text search across task text/description, note bodies, journal bodies, and project name/description at ' +
        'once — unlike search_tasks (tasks only) and list_notes (title/tags only, never body), this matches body ' +
        'content across every content type, and can be narrowed by date range and/or content type. Each result ' +
        "carries a `date` (task: done/due/created; note: last updated; journal: the entry's own date; project: " +
        'created) and a `snippet` excerpt with the match marked in **bold**. Note, journal and project results also carry ' +
        '`matches` — the 1-based line(s) of the body the query hit (`{line, text}`, up to 3, with `totalMatches` for ' +
        'the full count) — absent when only the title/tags matched. Results are ordered most-recent-first, ' +
        "not by text relevance (matches across different content types aren't meaningfully comparable on relevance " +
        'alone).',
      inputSchema: {
        query: z.string(),
        dateRange: z.object({ from: z.string().optional(), to: z.string().optional() }).optional(),
        types: z.array(CONTENT_TYPE).optional().describe('Restrict to these content types; searches all four if omitted.'),
      },
    },
    ({ query, dateRange, types }) =>
      wrap(() => searchService.searchEverything(workspacePath, { query, from: dateRange?.from, to: dateRange?.to, types })),
  );

  server.registerTool(
    'get_backlinks',
    {
      title: 'Get backlinks',
      description:
        'Everything whose text links to a journal day, note or task. Links are written inline in a journal body, note ' +
        'body or task description as [[target]] or [[target|label]], where target is a task id (t_a1b2c3), a journal ' +
        'date (2026-09-30), or a note slug or title. `id` is the task id, journal date, or note slug.',
      inputSchema: { kind: z.enum(['task', 'journal', 'note']), id: z.string() },
    },
    ({ kind, id }) => wrap(() => linksService.getBacklinks(workspacePath, kind, id)),
  );
}
