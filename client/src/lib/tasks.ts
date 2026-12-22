import { TASK_PRIORITIES } from '../types';
import type { IndexedTask, Task, TaskPriority } from '../types';

/** Sort rank: high -> low, with no priority after every level. */
function priorityRank(priority: TaskPriority | null): number {
  return priority ? TASK_PRIORITIES.indexOf(priority) : TASK_PRIORITIES.length;
}

/** `Array.prototype.sort` comparator — highest priority first, unprioritized
 * last. Sort is stable, so tasks of equal priority keep their existing
 * (due-date) order. */
export function byPriority(a: { priority: TaskPriority | null }, b: { priority: TaskPriority | null }): number {
  return priorityRank(a.priority) - priorityRank(b.priority);
}

/** `GET /api/tasks/open`'s `IndexedTask` (project name/color/slug joined
 * in) -> the `Task` shape `TaskRow`/`TaskForm` actually render. Same fields
 * modulo `created`/`createdAt` naming, which neither component reads off
 * directly — `project` (name/color) is passed to `TaskRow` separately so it
 * can show the badge ProjectDetailPage's own task lists don't need. Shared
 * by `DashboardPage`'s own buckets and `SearchModal`'s task results — both
 * render `IndexedTask` search/query results through the same `TaskRow`. */
export function toTask(t: IndexedTask): Task {
  return {
    id: t.id,
    status: t.status,
    text: t.text,
    due: t.due,
    priority: t.priority,
    remind: t.remind,
    every: t.every,
    series: t.series,
    created: t.createdAt,
    doingSince: t.doingSince,
    spentMinutes: t.spentMinutes,
    doneAt: t.doneAt,
    tags: t.tags,
    description: t.description,
    checklist: t.checklist,
  };
}
