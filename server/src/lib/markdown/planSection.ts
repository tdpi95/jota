// The day's plan (milestone 45, PLAN.md "Daily plan"): a `## Plan` section in
// that day's journal body, plain markdown, tasks referenced as `[[t_…]]`
// wikilinks. Nothing else about the journal format changes; a body with no
// such heading simply has no plan.
//
// The section is the `## Plan` heading (case-insensitive, closing `#`s
// allowed) and everything after it up to the next level-1 or level-2
// heading, a thematic break (`---`, `***`, `___`), or the end of the body.
// `###` headings inside it belong to the plan. Lines inside fenced code
// blocks are never read as boundaries. Only the first `## Plan` counts.
//
// Writing a plan ends it with a `---` line unless a heading already follows,
// so whatever the user writes under it later is the day's text, not part of
// the plan, and the next plan write can't replace it.

const PLAN_HEADING_RE = /^##[ \t]+plan[ \t]*(?:#+[ \t]*)?$/i;
const HEADING_END_RE = /^#{1,2}(?:[ \t]|$)/;
const BREAK_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;
const TASK_LINK_RE = /\[\[\s*(t_[A-Za-z0-9]+)\s*(?:\|[^\[\]\n]*)?\]\]/g;
const LEADING_BLANK_LINES_RE = /^(?:[ \t]*\r?\n)+/;

export const PLAN_HEADING = '## Plan';
export const PLAN_END = '---';

interface SectionLines {
  /** Line index of the `## Plan` heading. */
  start: number;
  /** First line after the plan's content: the ending heading or break, or
   * `lines.length` at the end of the body. */
  end: number;
  /** The section ends at a thematic break (which belongs to the plan's
   * framing: it is removed with it). */
  endsAtBreak: boolean;
}

function locate(lines: string[]): SectionLines | null {
  let fence: { ch: string; len: number } | null = null;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    const open = FENCE_OPEN_RE.exec(line);
    if (open) {
      const ch = open[1][0];
      const len = open[1].length;
      if (fence === null) fence = { ch, len };
      else if (ch === fence.ch && len >= fence.len && /^ {0,3}[`~]+[ \t]*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    if (start < 0) {
      if (PLAN_HEADING_RE.test(line)) start = i;
    } else if (HEADING_END_RE.test(line)) {
      return { start, end: i, endsAtBreak: false };
    } else if (BREAK_RE.test(line)) {
      return { start, end: i, endsAtBreak: true };
    }
  }
  return start < 0 ? null : { start, end: lines.length, endsAtBreak: false };
}

/** The plan's markdown, trimmed, or null when the body has no `## Plan`
 * heading (an empty section reads as ''). */
export function extractPlan(body: string): string | null {
  const lines = body.split('\n');
  const loc = locate(lines);
  if (!loc) return null;
  return lines
    .slice(loc.start + 1, loc.end)
    .join('\n')
    .trim();
}

function joinParts(before: string, after: string): string {
  const head = before.replace(/\s+$/, '');
  const tail = after.replace(LEADING_BLANK_LINES_RE, '');
  if (head === '') return tail;
  if (tail.trim() === '') return `${head}\n`;
  return `${head}\n\n${tail}`;
}

/**
 * Replaces what's under `## Plan` with `markdown`, leaving everything before
 * the heading and after the section as it was. With no heading yet, the
 * section goes at the top of the body. The plan is followed by a `---` line
 * unless a heading follows it. Empty `markdown` removes the heading, the
 * section and its `---` (and does nothing when there's no plan).
 */
export function replacePlan(body: string, markdown: string): string {
  const plan = markdown.replace(LEADING_BLANK_LINES_RE, '').replace(/\s+$/, '');
  const lines = body.split('\n');
  const loc = locate(lines);

  if (!loc) {
    if (plan === '') return body;
    const rest = body.replace(LEADING_BLANK_LINES_RE, '');
    const section = `${PLAN_HEADING}\n\n${plan}\n\n${PLAN_END}\n`;
    return rest.trim() === '' ? section : `${section}\n${rest}`;
  }

  const before = lines.slice(0, loc.start).join('\n');
  // After the plan: from the ending heading, or from the line after the
  // ending break (the break is the plan's and is rewritten with it).
  const after = lines.slice(loc.endsAtBreak ? loc.end + 1 : loc.end).join('\n');

  if (plan === '') return joinParts(before, after);

  const heading = lines[loc.start].replace(/\r$/, '');
  const followedByHeading = !loc.endsAtBreak && loc.end < lines.length;
  const section = followedByHeading ? `${heading}\n\n${plan}\n` : `${heading}\n\n${plan}\n\n${PLAN_END}\n`;
  const tail = after.replace(LEADING_BLANK_LINES_RE, '');
  const head = before === '' ? '' : `${before.replace(/\s+$/, '')}\n\n`;
  return tail.trim() === '' ? `${head}${section}` : `${head}${section}\n${tail}`;
}

/** The body with the plan section taken out, for "what did I write that
 * day" summaries that shouldn't lead with the plan. */
export function withoutPlan(body: string): string {
  return replacePlan(body, '');
}

/** Distinct task ids the plan links to, in order (`[[t_…]]` and
 * `[[t_…|label]]`; links inside code don't count). */
export function planTaskIds(plan: string): string[] {
  const text = plan.replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:\n\1[^\n]*(?=\n|$)|$)/gm, '').replace(/`[^`\n]*`/g, '');
  const ids: string[] = [];
  for (const match of text.matchAll(TASK_LINK_RE)) if (!ids.includes(match[1])) ids.push(match[1]);
  return ids;
}
