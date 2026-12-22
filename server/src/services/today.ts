// The day briefing (milestone 45, PLAN.md "Daily plan"): what's needed to plan
// a day in one call. Backs the MCP `get_today` tool and the Dashboard's brief
// card (`GET /api/today`), so both see the same thing. `recall()` stays the
// memory briefing; this is the day briefing.
//
// With an MCP privacy policy, hidden tasks and private journal days are left
// out; the app passes none and sees everything.

import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from '../lib/httpError.js';
import { queryTaskById, type IndexedTask } from '../lib/index/queries.js';
import { stripEncryptedTokens } from '../lib/markdown/encrypted.js';
import { extractPlan, planTaskIds, withoutPlan } from '../lib/markdown/planSection.js';
import type { TaskPriority, TaskStatus } from '../types.js';
import { getHabits } from './habits.js';
import { getJournalEntry, listJournalYear } from './journal.js';
import { memoryToday } from './memory.js';
import { hasPrivateTag, taskHidden, type McpPrivacy } from './privacy.js';
import { INBOX_SLUG } from './projects.js';
import { getSchedule, type ScheduleEvent } from './schedule.js';
import { listOpenTasks } from './tasks.js';

/** Each task list is cut to this many, highest priority first; `counts`
 * keeps the real totals. */
export const TODAY_LIST_LIMIT = 25;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRIORITY_RANK: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 };

export interface TodayTask {
  id: string;
  projectSlug: string;
  projectName: string;
  text: string;
  status: TaskStatus;
  due: string | null;
  priority: TaskPriority | null;
  /** Recurrence rule, for a recurring task (milestone 48). */
  every: string | null;
}

export interface Today {
  date: string;
  /** Today's `## Plan` section, or null when there isn't one yet. `tasks`
   * are the tasks it links to, with their current status; `missing` are
   * linked ids that no longer exist (or that an agent can't see). */
  plan: { markdown: string; tasks: TodayTask[]; missing: string[] } | null;
  tasks: { overdue: TodayTask[]; dueToday: TodayTask[]; doing: TodayTask[] };
  /** `inbox`: open tasks in the inbox, waiting to be sorted (milestone 47). */
  counts: { overdue: number; dueToday: number; doing: number; open: number; inbox: number };
  /** The day's calendar events (milestone 49), all-day ones first. */
  events: ScheduleEvent[];
  /** Habits due or done today, with their streaks (milestone 48). */
  habits: { taskId: string; projectSlug: string; text: string; state: 'due' | 'done'; streak: number }[];
  /** The last journal day before `date` with something written: its first
   * lines (the plan left out) and its plan. */
  previousDay: { date: string; firstLines: string[]; plan: string | null } | null;
}

export interface TodayOptions {
  /** YYYY-MM-DD; defaults to today in the alert time zone. */
  date?: string;
  /** MCP only: hide private and excluded-project items. */
  privacy?: McpPrivacy;
  homeDir?: string;
}

function toTodayTask(t: IndexedTask): TodayTask {
  return { id: t.id, projectSlug: t.projectSlug, projectName: t.projectName, text: t.text, status: t.status, due: t.due, priority: t.priority, every: t.every };
}

function byPriorityThenDue(a: IndexedTask, b: IndexedTask): number {
  const pa = a.priority ? PRIORITY_RANK[a.priority] : 3;
  const pb = b.priority ? PRIORITY_RANK[b.priority] : 3;
  return pa - pb || (a.due ?? '9999').localeCompare(b.due ?? '9999');
}

function firstLines(body: string, count: number): string[] {
  return stripEncryptedTokens(withoutPlan(body))
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '')
    .slice(0, count)
    .map((l) => (l.length > 160 ? `${l.slice(0, 159)}…` : l));
}

function previousDay(workspacePath: string, date: string, privacy: McpPrivacy | undefined): Today['previousDay'] {
  let years: string[];
  try {
    years = fs
      .readdirSync(path.join(workspacePath, 'journal'))
      .filter((y) => /^\d{4}$/.test(y) && y <= date.slice(0, 4))
      .sort()
      .reverse();
  } catch {
    return null;
  }
  for (const year of years) {
    const days = listJournalYear(workspacePath, year)
      .filter((d) => d.hasBody && d.date < date && !(privacy && hasPrivateTag(d.tags)))
      .sort((a, b) => b.date.localeCompare(a.date));
    for (const day of days) {
      try {
        const body = getJournalEntry(workspacePath, year, day.date).body;
        const lines = firstLines(body, 3);
        const plan = extractPlan(body);
        if (lines.length > 0 || plan) return { date: day.date, firstLines: lines, plan: plan || null };
      } catch {
        // an unreadable day is skipped
      }
    }
  }
  return null;
}

export function getToday(workspacePath: string, opts: TodayOptions = {}): Today {
  const date = opts.date ?? memoryToday();
  if (!DATE_RE.test(date)) throw new HttpError(`invalid date "${date}", expected YYYY-MM-DD`, 400);
  const privacy = opts.privacy;
  const visible = (t: IndexedTask) => !privacy || !taskHidden(privacy, t);

  const open = listOpenTasks(workspacePath).filter(visible);
  const doing = open.filter((t) => t.status === 'doing').sort(byPriorityThenDue);
  const overdue = open.filter((t) => t.status !== 'doing' && t.due !== null && t.due < date).sort(byPriorityThenDue);
  const dueToday = open.filter((t) => t.status !== 'doing' && t.due === date).sort(byPriorityThenDue);

  let plan: Today['plan'] = null;
  const entry = getJournalEntry(workspacePath, date.slice(0, 4), date);
  if (!(privacy && hasPrivateTag(entry.frontmatter.tags))) {
    const markdown = extractPlan(entry.body);
    if (markdown) {
      const tasks: TodayTask[] = [];
      const missing: string[] = [];
      for (const id of planTaskIds(markdown)) {
        const task = queryTaskById(workspacePath, id);
        if (task && visible(task)) tasks.push(toTodayTask(task));
        else missing.push(id);
      }
      plan = { markdown, tasks, missing };
    }
  }

  const cut = (list: IndexedTask[]) => list.slice(0, TODAY_LIST_LIMIT).map(toTodayTask);
  return {
    date,
    plan,
    tasks: { overdue: cut(overdue), dueToday: cut(dueToday), doing: cut(doing) },
    counts: { overdue: overdue.length, dueToday: dueToday.length, doing: doing.length, open: open.length, inbox: open.filter((t) => t.projectSlug === INBOX_SLUG).length },
    events: getSchedule(workspacePath, { from: date, forAgent: privacy !== undefined, homeDir: opts.homeDir }).events,
    habits: getHabits(workspacePath, { date, privacy }).flatMap((h) =>
      h.state === 'upcoming' ? [] : [{ taskId: h.taskId, projectSlug: h.projectSlug, text: h.text, state: h.state, streak: h.streak }],
    ),
    previousDay: previousDay(workspacePath, date, privacy),
  };
}
