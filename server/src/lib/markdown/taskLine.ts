import { TASK_PRIORITIES } from '../../types.js';
import { normalizeEveryValue } from '../every.js';
import type { ChecklistItem, Task, TaskPriority, TaskStatus } from '../../types.js';

// The task-line grammar: everything else (services, MCP tools, UI) depends on
// this being exactly right. See PLAN.md's "Storage format" section for the
// grammar spec. On write, tokens are always re-emitted in this fixed order:
//
//   @due(YYYY-MM-DD) -> @priority(high|medium|low)
//     -> @remind(YYYY-MM-DDTHH:MM, local) -> @every(rule) -> @series(s_xxxxxx)
//     -> @created(ISO8601 UTC)
//     -> @doingSince(ISO8601 UTC)
//     -> @spent(XhYm) -> @done(YYYY-MM-DD) -> #tag(s) -> <!-- id:t_xxxxxx -->
//
// On read, tokens are accepted in any order/whitespace — the regex below
// matches each token type regardless of position in the line.

const CHECKBOX_RE = /^- \[( |x|\/)\] (.*)$/;

/** A checklist (sub-task) item line, one indent level beneath the task's own
 * checkbox line — plain `[ ]`/`[x]` only, no `[/]` "doing": sub-items have no
 * time tracking of their own. */
const CHECKLIST_ITEM_RE = /^- \[( |x)\] (.*)$/;

/** Matches one recognized inline token; alternation groups line up 1:1 with
 * the `groups` destructure in parseTaskTokens below. */
const TOKEN_RE =
  /@due\(([^)]*)\)|@priority\(([^)]*)\)|@remind\(([^)]*)\)|@every\(([^)]*)\)|@series\(([^)]*)\)|@created\(([^)]*)\)|@doingSince\(([^)]*)\)|@spent\(([^)]*)\)|@done\(([^)]*)\)|#([^\s#()]+)|<!--\s*id:(\S+?)\s*-->/g;

/** A parsed project body is a sequence of blocks: recognized tasks, and raw
 * content (anything else) preserved verbatim so the parser never silently
 * drops content it doesn't understand — see PLAN.md's "non-destructive to
 * content it doesn't understand" requirement. */
export type ProjectBodyBlock = { type: 'task'; task: Task } | { type: 'raw'; text: string };

/** Compact human duration, e.g. "2h15m", "45m", "3h", "1d2h15m", "3d". A day
 * is a flat 24h (no calendar/timezone awareness — `spentMinutes` is a plain
 * cumulative counter, not tied to clock days) so a long-running task doesn't
 * grow into unreadable triple-digit hour counts. Empty minutes -> "". */
export function formatDuration(totalMinutes: number): string {
  if (totalMinutes <= 0) return '';
  const d = Math.floor(totalMinutes / 1440);
  const rest = totalMinutes % 1440;
  const h = Math.floor(rest / 60);
  const m = rest % 60;
  return `${d > 0 ? `${d}d` : ''}${h > 0 ? `${h}h` : ''}${m > 0 ? `${m}m` : ''}`;
}

export function parseDuration(raw: string): number {
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/.exec(raw.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) {
    throw new Error(`Invalid @spent duration: "${raw}"`);
  }
  const days = m[1] ? parseInt(m[1], 10) : 0;
  const hours = m[2] ? parseInt(m[2], 10) : 0;
  const minutes = m[3] ? parseInt(m[3], 10) : 0;
  return days * 1440 + hours * 60 + minutes;
}

/** Lenient on read, like the rest of the grammar: an unrecognized value (a
 * hand-typo like `@priority(urgent)`) is treated as no priority rather than
 * failing the whole project file to parse. */
function parsePriority(raw: string): TaskPriority | null {
  const value = raw.trim().toLowerCase();
  return (TASK_PRIORITIES as readonly string[]).includes(value) ? (value as TaskPriority) : null;
}

/** `YYYY-MM-DDTHH:MM`, optionally with seconds (dropped). Shared with the
 * service layer's input validation so read and write agree on the shape. */
export function normalizeRemindValue(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(raw.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const probe = new Date(y, mo - 1, d, h, mi);
  if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) return null;
  if (h > 23 || mi > 59) return null;
  return raw.trim().slice(0, 16);
}

interface ParsedTokens {
  text: string;
  due: string | null;
  priority: TaskPriority | null;
  remind: string | null;
  every: string | null;
  series: string | null;
  created: string;
  doingSince: string | null;
  spentMinutes: number;
  doneAt: string | null;
  tags: string[];
  id: string;
}

function parseTaskTokens(rest: string): ParsedTokens {
  let due: string | null = null;
  let priority: TaskPriority | null = null;
  let remind: string | null = null;
  let every: string | null = null;
  let series: string | null = null;
  let created: string | null = null;
  let doingSince: string | null = null;
  let spentMinutes = 0;
  let doneAt: string | null = null;
  const tags: string[] = [];
  let id: string | null = null;

  const text = rest
    .replace(TOKEN_RE, (_m, dueM, priorityM, remindM, everyM, seriesM, createdM, doingSinceM, spentM, doneM, tagM, idM) => {
      if (dueM !== undefined) due = dueM;
      else if (priorityM !== undefined) priority = parsePriority(priorityM);
      // Same leniency as priority: a malformed hand-typed value reads as no
      // reminder (and is dropped on the next app write) instead of failing.
      else if (remindM !== undefined) remind = normalizeRemindValue(remindM);
      // An unknown rule reads as no recurrence, like an unknown priority.
      else if (everyM !== undefined) every = normalizeEveryValue(everyM);
      else if (seriesM !== undefined) series = seriesM.trim() || null;
      else if (createdM !== undefined) created = createdM;
      else if (doingSinceM !== undefined) doingSince = doingSinceM;
      else if (spentM !== undefined) spentMinutes = parseDuration(spentM);
      else if (doneM !== undefined) doneAt = doneM;
      else if (tagM !== undefined) tags.push(tagM);
      else if (idM !== undefined) id = idM;
      return '';
    })
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!created) throw new Error(`Task line missing required @created(...) token: "${rest}"`);
  if (!id) throw new Error(`Task line missing required <!-- id:... --> token: "${rest}"`);

  return { text, due, priority, remind, every, series, created, doingSince, spentMinutes, doneAt, tags, id };
}

/** Serializes one task to its checkbox line + indented checklist/description
 * lines (if any), joined with '\n'. Does not include a trailing newline.
 * Checklist items (if any) come immediately after the checkbox line, then
 * the description — no blank line between either section, matching the
 * existing checkbox-line-to-description precedent (see the fixture); a
 * blank separator would round-trip back into the description as a spurious
 * leading blank line (parseProjectBody only ends the checklist section on
 * the first indented line that isn't checklist-shaped, so no separator is
 * needed for the two to parse apart cleanly). */
export function serializeTask(task: Task): string {
  const marker = task.status === 'done' ? 'x' : task.status === 'doing' ? '/' : ' ';

  const tokens: string[] = [];
  if (task.due) tokens.push(`@due(${task.due})`);
  if (task.priority) tokens.push(`@priority(${task.priority})`);
  if (task.remind) tokens.push(`@remind(${task.remind})`);
  if (task.every) tokens.push(`@every(${task.every})`);
  if (task.series) tokens.push(`@series(${task.series})`);
  tokens.push(`@created(${task.created})`);
  if (task.doingSince) tokens.push(`@doingSince(${task.doingSince})`);
  if (task.spentMinutes > 0) tokens.push(`@spent(${formatDuration(task.spentMinutes)})`);
  if (task.doneAt) tokens.push(`@done(${task.doneAt})`);
  for (const tag of task.tags) tokens.push(`#${tag}`);
  tokens.push(`<!-- id:${task.id} -->`);

  const line = `- [${marker}] ${task.text} ${tokens.join(' ')}`;
  const checklistLines = task.checklist.map((item) => `  - [${item.done ? 'x' : ' '}] ${item.text}`);
  const descLines = task.description ? task.description.split('\n').map((l) => (l === '' ? '' : `  ${l}`)) : [];
  if (checklistLines.length === 0 && descLines.length === 0) return line;
  return [line, ...checklistLines, ...descLines].join('\n');
}

/** Parses a project file's body (frontmatter already stripped) into an
 * ordered sequence of task/raw blocks. */
export function parseProjectBody(body: string): ProjectBodyBlock[] {
  const lines = body.split('\n');
  const blocks: ProjectBodyBlock[] = [];
  let raw: string[] = [];
  let i = 0;

  const flushRaw = () => {
    if (raw.length > 0) {
      blocks.push({ type: 'raw', text: raw.join('\n') });
      raw = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const m = CHECKBOX_RE.exec(line);
    if (!m) {
      raw.push(line);
      i++;
      continue;
    }
    flushRaw();

    const status: TaskStatus = m[1] === 'x' ? 'done' : m[1] === '/' ? 'doing' : 'todo';
    const tokens = parseTaskTokens(m[2]);
    i++;

    // Checklist: indented (2-space) lines immediately beneath the checkbox
    // line, each itself a plain `- [ ]`/`- [x]` item. Stops at the first
    // indented line that isn't checklist-shaped (including a blank line) —
    // whatever's left of the indented block is the description, parsed
    // below exactly as before checklists existed.
    const checklist: ChecklistItem[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (!/^ {2}/.test(l)) break;
      const cm = CHECKLIST_ITEM_RE.exec(l.slice(2));
      if (!cm) break;
      checklist.push({ done: cm[1] === 'x', text: cm[2] });
      i++;
    }

    // Description: indented (2-space) continuation lines. A run of blank
    // lines only belongs to the description if a further indented line
    // follows it (i.e. it's a paragraph break, not the end of the block).
    const descLines: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (l === '') {
        let j = i;
        while (j < lines.length && lines[j] === '') j++;
        if (j < lines.length && /^ {2}/.test(lines[j])) {
          for (let k = i; k < j; k++) descLines.push('');
          i = j;
          continue;
        }
        break;
      }
      if (/^ {2}/.test(l)) {
        descLines.push(l.slice(2));
        i++;
        continue;
      }
      break;
    }
    while (descLines.length > 0 && descLines[descLines.length - 1] === '') descLines.pop();
    const description = descLines.length > 0 ? descLines.join('\n') : null;

    blocks.push({
      type: 'task',
      task: {
        id: tokens.id,
        status,
        text: tokens.text,
        due: tokens.due,
        priority: tokens.priority,
        remind: tokens.remind,
        every: tokens.every,
        series: tokens.series,
        created: tokens.created,
        doingSince: tokens.doingSince,
        spentMinutes: tokens.spentMinutes,
        doneAt: tokens.doneAt,
        tags: tokens.tags,
        description,
        checklist,
      },
    });
  }
  flushRaw();
  return blocks;
}

export function serializeProjectBody(blocks: ProjectBodyBlock[]): string {
  return blocks.map((b) => (b.type === 'raw' ? b.text : serializeTask(b.task))).join('\n');
}

export function tasksOf(blocks: ProjectBodyBlock[]): Task[] {
  return blocks.filter((b): b is { type: 'task'; task: Task } => b.type === 'task').map((b) => b.task);
}
