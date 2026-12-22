// Task CRUD service (PLAN.md "Backend" + milestone 7) — a task always lives
// inside its project's file, so create/update/delete load+save through
// services/projects.ts's exported file helpers rather than touching the
// filesystem directly (one implementation of "read/write a project file").

import { differenceInMinutes } from 'date-fns';

import { firstDue, isRealDate, nextOccurrence, normalizeEveryValue } from '../lib/every.js';
import { HttpError } from '../lib/httpError.js';
import { generateSeriesId, generateTaskId } from '../lib/ids.js';
import {
  queryAllTasksForReport,
  queryDueReminders,
  queryJournalLinksForTask,
  queryOpenTasks,
  querySearchTasks,
  queryTaskById,
  relevantDateOf,
  type IndexedTask,
} from '../lib/index/queries.js';
import { normalizeRemindValue, type ProjectBodyBlock } from '../lib/markdown/taskLine.js';
import { TASK_PRIORITIES } from '../types.js';
import type { ChecklistItem, Task, TaskPriority, TaskStatus } from '../types.js';
import { getProject, loadProjectFile, loadProjectFileForWrite, saveProjectFile, saveProjectFiles } from './projects.js';
import { refreshLinkedTaskTitles } from './journal.js';
import { memoryToday } from './memory.js';
import { locked } from '../lib/vaultLock.js';
import { guardEdit, type EditGuard } from '../lib/editGuard.js';

export class TaskServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'TaskServiceError';
  }
}

export interface CreateTaskInput {
  text: string;
  due?: string | null;
  priority?: TaskPriority | null;
  /** `YYYY-MM-DDTHH:MM`, local time. */
  remind?: string | null;
  /** Recurrence rule (lib/every.ts), e.g. `day`, `2 weeks`, `mon,thu`. */
  every?: string | null;
  tags?: string[];
  description?: string | null;
  checklist?: ChecklistItem[];
}

export interface UpdateTaskInput extends EditGuard {
  text?: string;
  description?: string | null;
  due?: string | null;
  /** `null` clears the priority; `undefined` leaves it untouched. */
  priority?: TaskPriority | null;
  /** `YYYY-MM-DDTHH:MM` local time; `null` clears, `undefined` leaves it. */
  remind?: string | null;
  /** Recurrence rule; `null` stops it, `undefined` leaves it. */
  every?: string | null;
  tags?: string[];
  /**
   * Full replacement of the task's checklist (sub-tasks), same
   * full-replace-on-provide convention as `tags` — the caller (UI or agent)
   * already has the current array and sends back the whole thing with one
   * item toggled/added/removed/edited, rather than an index-addressed
   * add/toggle/remove tool per operation.
   */
  checklist?: ChecklistItem[];
  status?: TaskStatus;
  /**
   * Reorders the task within the project file (drag-and-drop on the Kanban
   * columns, PLAN.md's "task order" note under milestone 18) — `undefined`
   * (the default for every other caller) leaves position untouched; `null`
   * moves the task's block to the very front of the file; a task id moves it
   * to immediately after that task's block. Order has no dedicated field —
   * it's purely the position of the task's block in `ParsedProjectFile.blocks`
   * (see lib/markdown/project.ts), so this is a real (small) file edit like
   * any other update, not a separate concept the index needs to track.
   */
  afterTaskId?: string | null;
}

type TaskBlock = { type: 'task'; task: Task };

function findTaskBlock(blocks: ProjectBodyBlock[], taskId: string): TaskBlock {
  const block = blocks.find((b): b is TaskBlock => b.type === 'task' && b.task.id === taskId);
  if (!block) throw new TaskServiceError(`no task with id "${taskId}"`, 404);
  return block;
}

/**
 * Applies the doing-timer transition in-place (PLAN.md "Doing-timer
 * transition" pseudocode, verbatim): folds elapsed `doing` time into
 * `spentMinutes` when leaving 'doing', starts `doingSince` when entering it,
 * and tracks `doneAt`. A same-status "change" is a no-op guard against
 * double-counting.
 */
function applyStatusTransition(task: Task, newStatus: TaskStatus, now: Date, today: string): void {
  if (newStatus === task.status) return;

  if (task.status === 'doing' && task.doingSince) {
    task.spentMinutes += Math.max(0, differenceInMinutes(now, new Date(task.doingSince)));
    task.doingSince = null;
  }
  if (newStatus === 'doing') task.doingSince = now.toISOString();
  if (newStatus === 'done') task.doneAt = today;
  else if (task.status === 'done') task.doneAt = null;
  task.status = newStatus;
}

/** Validates a caller-supplied priority (REST bodies are untyped): a blank
 * or null value means "no priority", anything else must be a known level. */
function normalizePriority(value: unknown): TaskPriority | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value)) return value as TaskPriority;
  throw new TaskServiceError(`priority must be one of ${TASK_PRIORITIES.join(', ')}`, 400);
}

/** Validates a caller-supplied reminder: blank/null clears it, otherwise it
 * must be a real local `YYYY-MM-DDTHH:MM` (seconds are accepted and dropped,
 * since some `datetime-local` inputs send them). */
function normalizeRemind(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized = typeof value === 'string' ? normalizeRemindValue(value) : null;
  if (!normalized) throw new TaskServiceError('remind must be a local date-time in the form YYYY-MM-DDTHH:MM', 400);
  return normalized;
}

/** Validates a caller-supplied recurrence rule; blank/null means none. */
function normalizeEvery(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const normalized = typeof value === 'string' ? normalizeEveryValue(value) : null;
  if (!normalized) {
    throw new TaskServiceError(
      'every must be a rule like day, weekday, week, 2 weeks, mon,thu, month, month on 15 or year, optionally ending in ! to count from completion',
      400,
    );
  }
  return normalized;
}

/** What a recurring task always has: a due date, and a series id once it's
 * tagged `#habit` (its streak needs one that survives a rename). */
function completeRecurrence(task: Task, today: string): void {
  if (!task.every) return;
  if (!task.due && task.status !== 'done') task.due = firstDue(task.every, today);
  if (!task.series && task.tags.some((tag) => tag.toLowerCase() === 'habit')) task.series = generateSeriesId();
}

/** The occurrence that follows a completed recurring task, or null. */
function buildNextOccurrence(done: Task, now: Date): Task | null {
  if (!done.every || !done.doneAt) return null;
  const next = nextOccurrence(done.every, done.due, isRealDate(done.doneAt) ? done.doneAt : memoryToday());
  if (!next) return null;
  return {
    id: generateTaskId(),
    status: 'todo',
    text: done.text,
    due: next.due,
    priority: done.priority,
    remind: null,
    every: next.every,
    series: done.series,
    created: now.toISOString(),
    doingSince: null,
    spentMinutes: 0,
    doneAt: null,
    tags: [...done.tags],
    description: done.description,
    checklist: done.checklist.map((item) => ({ ...item, done: false })),
  };
}

/** Finds the next occurrence a completed task created, if nobody has
 * touched it since: reopening the task takes it back out, so a mis-click on
 * "done" never leaves a duplicate. */
function findUntouchedNext(blocks: ProjectBodyBlock[], done: Task): number {
  const expected = buildNextOccurrence(done, new Date());
  if (!expected) return -1;
  const shape = (task: Task) => JSON.stringify({ ...task, id: '', created: '' });
  return blocks.findIndex((b) => b.type === 'task' && b.task.id !== done.id && shape(b.task) === shape(expected));
}

export const createTask = locked(function createTask(workspacePath: string, slug: string, input: CreateTaskInput, origin = 'api'): Task {
  const text = input.text?.trim();
  if (!text) throw new TaskServiceError('text is required', 400);

  const parsed = loadProjectFileForWrite(workspacePath, slug);
  const task: Task = {
    id: generateTaskId(),
    status: 'todo',
    text,
    due: input.due ?? null,
    priority: normalizePriority(input.priority),
    remind: normalizeRemind(input.remind),
    every: normalizeEvery(input.every),
    series: null,
    created: new Date().toISOString(),
    doingSince: null,
    spentMinutes: 0,
    doneAt: null,
    tags: input.tags ?? [],
    description: input.description ?? null,
    checklist: input.checklist ?? [],
  };
  completeRecurrence(task, memoryToday());
  parsed.blocks.push({ type: 'task', task });

  saveProjectFile(workspacePath, slug, parsed, origin, `create_task ${task.id} (${slug})`);
  return task;
});

export const updateTask = locked(function updateTask(
  workspacePath: string,
  slug: string,
  taskId: string,
  edit: UpdateTaskInput,
  origin = 'api',
): Task {
  const parsed = loadProjectFile(workspacePath, slug);
  const block = findTaskBlock(parsed.blocks, taskId);
  const task = block.task;
  const { text, description, due, priority, remind, every, tags, checklist } = task;
  const input = guardEdit('This task', edit, { text, description, due, priority, remind, every, tags, checklist }, task);
  const fromStatus = task.status;

  const now = new Date();
  const today = memoryToday();
  // Before anything changes: the next occurrence a reopened task created.
  const reopening = fromStatus === 'done' && input.status !== undefined && input.status !== 'done';
  const takeBack = reopening ? findUntouchedNext(parsed.blocks, task) : -1;
  if (takeBack !== -1) parsed.blocks.splice(takeBack, 1);

  if (input.status !== undefined) applyStatusTransition(task, input.status, now, today);
  if (input.text !== undefined) task.text = input.text;
  if (input.description !== undefined) task.description = input.description;
  if (input.due !== undefined) task.due = input.due;
  if (input.priority !== undefined) task.priority = normalizePriority(input.priority);
  if (input.remind !== undefined) task.remind = normalizeRemind(input.remind);
  if (input.every !== undefined) task.every = normalizeEvery(input.every);
  if (input.tags !== undefined) task.tags = input.tags;
  if (input.checklist !== undefined) task.checklist = input.checklist;
  completeRecurrence(task, today);

  let reordered = false;
  if (input.afterTaskId !== undefined) {
    reordered = true;
    const fromIndex = parsed.blocks.indexOf(block);
    parsed.blocks.splice(fromIndex, 1);
    if (input.afterTaskId === null) {
      parsed.blocks.unshift(block);
    } else {
      const afterIndex = parsed.blocks.findIndex((b) => b.type === 'task' && b.task.id === input.afterTaskId);
      if (afterIndex === -1) throw new TaskServiceError(`no task with id "${input.afterTaskId}"`, 404);
      parsed.blocks.splice(afterIndex + 1, 0, block);
    }
  }

  // Completing a recurring task adds the next occurrence right above it, in
  // the same write and commit (so undoing the commit removes both).
  const next = fromStatus !== 'done' && task.status === 'done' ? buildNextOccurrence(task, now) : null;
  if (next) parsed.blocks.splice(parsed.blocks.indexOf(block), 0, { type: 'task', task: next });

  const notes: string[] = [];
  if (input.status !== undefined && input.status !== fromStatus) notes.push(`status ${fromStatus}→${task.status}`);
  if (next) notes.push(`next due ${next.due}`);
  if (reordered) notes.push('reordered');
  const message = notes.length > 0 ? `update_task ${taskId} ${notes.join(', ')} (${slug})` : `update_task ${taskId} (${slug})`;
  saveProjectFile(workspacePath, slug, parsed, origin, message);
  if (input.text !== undefined) refreshLinkedTaskTitles(workspacePath, taskId, origin);
  return task;
});

export const deleteTask = locked(function deleteTask(workspacePath: string, slug: string, taskId: string, origin = 'api'): void {
  const parsed = loadProjectFile(workspacePath, slug);
  const index = parsed.blocks.findIndex((b) => b.type === 'task' && b.task.id === taskId);
  if (index === -1) throw new TaskServiceError(`no task with id "${taskId}"`, 404);
  parsed.blocks.splice(index, 1);

  saveProjectFile(workspacePath, slug, parsed, origin, `delete_task ${taskId} (${slug})`);
  refreshLinkedTaskTitles(workspacePath, taskId, origin);
});

/**
 * Moves a task to another project (milestone 47, sorting the inbox): its
 * whole block — id, status, doing timer, spent time, tags, description,
 * checklist — leaves one file and is appended to the other, in one commit.
 * Journal links and `[[t_…]]` links name the task by id alone, so they keep
 * resolving. Moving into the inbox creates it if needed.
 */
export const moveTask = locked(function moveTask(workspacePath: string, slug: string, taskId: string, toProject: unknown, origin = 'api'): Task {
  const to = typeof toProject === 'string' ? toProject.trim() : '';
  if (!to) throw new TaskServiceError('toProject is required', 400);
  if (to === slug) throw new TaskServiceError(`task "${taskId}" is already in "${slug}"`, 400);

  const source = loadProjectFile(workspacePath, slug);
  const index = source.blocks.findIndex((b) => b.type === 'task' && b.task.id === taskId);
  if (index === -1) throw new TaskServiceError(`no task with id "${taskId}"`, 404);
  const target = loadProjectFileForWrite(workspacePath, to);

  const [block] = source.blocks.splice(index, 1);
  target.blocks.push(block);
  saveProjectFiles(
    workspacePath,
    [
      { slug, parsed: source },
      { slug: to, parsed: target },
    ],
    origin,
    `move_task ${taskId} ${slug}→${to} (${to})`,
  );
  return (block as TaskBlock).task;
});

/** A task's status read from its project file, or null when the project or
 * task is gone. For the alert outbox's "does this still matter" check. */
export function readTaskStatus(workspacePath: string, slug: string, taskId: string): TaskStatus | null {
  try {
    const block = loadProjectFile(workspacePath, slug).blocks.find((b): b is TaskBlock => b.type === 'task' && b.task.id === taskId);
    return block ? block.task.status : null;
  } catch {
    return null;
  }
}

/**
 * Called by the alert scheduler right before it sends a task reminder's
 * notification: removes the one-shot `@remind(...)` token (PLAN.md "Task
 * reminders"). `expected` is the value the scheduler saw in the index; the
 * token is only removed if the file still holds exactly that value, so a
 * reminder rescheduled in the meantime (by the UI or an agent) is never
 * wiped. Returns whether it cleared, i.e. whether the caller should notify.
 */
export const markTaskReminderFired = locked(function markTaskReminderFired(
  workspacePath: string,
  slug: string,
  taskId: string,
  expected: string,
  origin = 'reminder',
): boolean {
  const parsed = loadProjectFile(workspacePath, slug);
  const task = findTaskBlock(parsed.blocks, taskId).task;
  if (task.status === 'done' || task.remind === null || task.remind !== expected) return false;
  task.remind = null;
  saveProjectFile(workspacePath, slug, parsed, origin, `reminder_fired ${taskId} (${slug})`);
  return true;
});

// --- Aggregate/query reads (PLAN.md "Which reads go where" — these go
// through the index, not the source files, and can show stale data until
// the next reconciliation). ---

/** `GET /api/tasks/open` — every not-done task across all projects. */
export function listOpenTasks(workspacePath: string): IndexedTask[] {
  return queryOpenTasks(workspacePath);
}

/** `GET /api/tasks/reminders/due?now=` — not-done tasks whose reminder is
 * at or before `now`. `now` is the caller's local `YYYY-MM-DDTHH:MM`: like
 * the daily reminder, the server never decides what local time it is. */
export function listDueReminders(workspacePath: string, now: unknown): IndexedTask[] {
  const normalized = typeof now === 'string' ? normalizeRemindValue(now) : null;
  if (!normalized) throw new TaskServiceError('now must be a local date-time in the form YYYY-MM-DDTHH:MM', 400);
  return queryDueReminders(workspacePath, normalized);
}

/** `GET /api/tasks/search?q=` — empty/whitespace-only query returns no
 * results rather than the whole vault. */
export function searchTasks(workspacePath: string, q: string): IndexedTask[] {
  const query = q?.trim();
  if (!query) return [];
  return querySearchTasks(workspacePath, query);
}

/** `GET /api/tasks/:taskId/journal-links` — dates of every journal entry
 * linking to this task; 404s if the task id doesn't exist at all (not just
 * an empty link list) so the caller can tell "no links" from "no such task". */
export function getJournalLinksForTask(workspacePath: string, taskId: string): string[] {
  if (!queryTaskById(workspacePath, taskId)) throw new TaskServiceError(`no task with id "${taskId}"`, 404);
  return queryJournalLinksForTask(workspacePath, taskId);
}

export interface TaskSummaryInput {
  projectSlug?: string;
  status?: TaskStatus;
  /** YYYY-MM-DD, inclusive; filters on each task's `relevantDateOf` (see
   * lib/index/queries.ts) the same way services/reports.ts does. */
  from?: string;
  to?: string;
}

export interface TaskSummary {
  totalCount: number;
  byStatus: Record<TaskStatus, number>;
  byProject: { projectSlug: string; projectName: string; count: number }[];
  /** Not-done tasks whose due date is in the past, within the filtered set. */
  overdueCount: number;
  tasks: IndexedTask[];
}

/**
 * `get_task_summary` MCP tool (PLAN.md: "returning structured aggregates —
 * the calling agent narrates the summary itself, no summarization logic
 * needed server-side"). `projectSlug`, if given, is validated the same way
 * `get_project` is (404 with a "did you mean" hint via services/projects.ts)
 * rather than silently returning an empty summary for a typo'd slug.
 */
export function getTaskSummary(
  workspacePath: string,
  input: TaskSummaryInput = {},
  /** Leaves tasks out before counting — MCP privacy (milestone 44). */
  include: (task: IndexedTask) => boolean = () => true,
): TaskSummary {
  if (input.projectSlug) getProject(workspacePath, input.projectSlug); // throws 404 if unknown

  const today = new Date().toISOString().slice(0, 10);
  const tasks = queryAllTasksForReport(workspacePath).filter((t) => {
    if (!include(t)) return false;
    if (input.projectSlug && t.projectSlug !== input.projectSlug) return false;
    if (input.status && t.status !== input.status) return false;
    const date = relevantDateOf(t);
    if (input.from && date < input.from) return false;
    if (input.to && date > input.to) return false;
    return true;
  });

  const byStatus: Record<TaskStatus, number> = { todo: 0, doing: 0, done: 0 };
  const byProjectMap = new Map<string, { projectSlug: string; projectName: string; count: number }>();
  let overdueCount = 0;
  for (const t of tasks) {
    byStatus[t.status]++;
    const entry = byProjectMap.get(t.projectSlug) ?? { projectSlug: t.projectSlug, projectName: t.projectName, count: 0 };
    entry.count++;
    byProjectMap.set(t.projectSlug, entry);
    if (t.status !== 'done' && t.due && t.due < today) overdueCount++;
  }

  return {
    totalCount: tasks.length,
    byStatus,
    byProject: [...byProjectMap.values()].sort((a, b) => b.count - a.count),
    overdueCount,
    tasks,
  };
}
