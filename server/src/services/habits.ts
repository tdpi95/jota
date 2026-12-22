// Habits (milestone 48): recurring tasks tagged `#habit`. A habit's
// occurrences are ordinary tasks sharing a `@series(...)` id; its streak is
// worked out from them on every read, never stored.

import { HttpError } from '../lib/httpError.js';
import { isRealDate, parseEvery, scheduleAfter } from '../lib/every.js';
import { queryHabitTasks, type IndexedTask } from '../lib/index/queries.js';
import { memoryToday } from './memory.js';
import { taskHidden, type McpPrivacy } from './privacy.js';

export type HabitDay = { date: string; state: 'done' | 'missed' | 'pending' };

export interface Habit {
  /** The occurrence to tick: the open one, or the one done today. */
  taskId: string;
  projectSlug: string;
  projectName: string;
  text: string;
  every: string;
  due: string | null;
  /** `due`: waiting today (or late); `done`: done today; `upcoming`: next
   * due on a later day. */
  state: 'due' | 'done' | 'upcoming';
  /** Scheduled days in a row it was done, up to now. A day still waiting
   * doesn't break it. */
  streak: number;
  /** The last scheduled days, oldest first. */
  recent: HabitDay[];
}

const RECENT_DAYS = 14;
/** Enough for years of a daily habit; stops a hand-typed ancient date. */
const MAX_SLOTS = 1500;

/** The scheduled days one occurrence covers. Done late, it counts for the
 * last scheduled day up to then and the ones before it were missed. */
function daysOf(o: IndexedTask, today: string): HabitDay[] {
  const start = isRealDate(o.due) ? o.due : o.doneAt;
  if (!start) return [{ date: today, state: 'pending' }];
  const done = o.status === 'done';
  const until = done ? (o.doneAt ?? start) : today;
  if (!done && start > today) return [];
  const slots = [start];
  const rule = parseEvery(o.every ?? '');
  if (rule) {
    for (const d of scheduleAfter(rule, start)) {
      if (d > until || slots.length >= MAX_SLOTS) break;
      slots.push(d);
    }
  }
  return slots.map((date, i) => ({ date, state: i < slots.length - 1 ? 'missed' : done ? 'done' : 'pending' }));
}

/** Streak and recent days of one habit, from all its occurrences. */
export function habitHistory(occurrences: IndexedTask[], today: string): { streak: number; recent: HabitDay[] } {
  const byDate = new Map<string, HabitDay>();
  for (const day of occurrences.flatMap((o) => daysOf(o, today))) {
    const known = byDate.get(day.date);
    if (!known || day.state === 'done') byDate.set(day.date, day);
  }
  const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  let streak = 0;
  for (const day of [...days].reverse()) {
    if (day.state === 'missed') break;
    if (day.state === 'done') streak++;
  }
  return { streak, recent: days.slice(-RECENT_DAYS) };
}

/** Every current habit: `GET /api/habits`, and `get_today` for agents. */
export function getHabits(workspacePath: string, opts: { date?: string; privacy?: McpPrivacy } = {}): Habit[] {
  const date = opts.date ?? memoryToday();
  if (!isRealDate(date)) throw new HttpError(`invalid date "${date}", expected YYYY-MM-DD`, 400);
  const { privacy } = opts;

  const groups = new Map<string, IndexedTask[]>();
  for (const task of queryHabitTasks(workspacePath)) {
    if (privacy && taskHidden(privacy, task)) continue;
    const key = task.series ?? task.id;
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }

  const habits: Habit[] = [];
  for (const occurrences of groups.values()) {
    const open = occurrences.find((o) => o.status !== 'done');
    const doneToday = occurrences.find((o) => o.status === 'done' && o.doneAt === date);
    const waiting = open && (!isRealDate(open.due) || open.due <= date);
    const shown = waiting ? open : (doneToday ?? open);
    if (!shown) continue; // stopped: nothing open and nothing done today
    habits.push({
      taskId: shown.id,
      projectSlug: shown.projectSlug,
      projectName: shown.projectName,
      text: shown.text,
      every: shown.every ?? '',
      due: shown.due,
      state: waiting ? 'due' : shown === doneToday ? 'done' : 'upcoming',
      ...habitHistory(occurrences, date),
    });
  }
  return habits.sort((a, b) => a.text.localeCompare(b.text));
}
