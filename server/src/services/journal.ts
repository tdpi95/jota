// Journal entry service (PLAN.md "Backend" + milestone 8) — the one
// implementation both routes/journal.ts and (later) the MCP server call.
// Single-entry reads/writes always go straight to the file (never the
// index, per PLAN.md "which reads go where"); the year listing is the one
// aggregate view here and reads from the index instead.

import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from '../lib/httpError.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import { openIndexDb } from '../lib/index/db.js';
import { ENCRYPTED_TOKEN_GUARD_MESSAGE, isMcpOrigin, missingEncryptedTokens } from '../lib/markdown/encrypted.js';
import { FrontmatterParseError } from '../lib/markdown/frontmatter.js';
import { parseJournalFile, serializeJournalFile, type ParsedJournalFile } from '../lib/markdown/journal.js';
import { extractPlan, replacePlan } from '../lib/markdown/planSection.js';
import { commitChange } from '../lib/vaultGit.js';
import { queryJournalLinksForTask } from '../lib/index/queries.js';
import { listProjects } from './projects.js';
import type { JournalFrontmatter } from '../types.js';
import { locked } from '../lib/vaultLock.js';
import { guardEdit, type EditGuard } from '../lib/editGuard.js';

export class JournalServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'JournalServiceError';
  }
}

export interface JournalEntry {
  date: string;
  frontmatter: JournalFrontmatter;
  body: string;
}

export interface JournalEntrySummary {
  date: string;
  hasBody: boolean;
  tags: string[];
}

export interface JournalEntryFull extends JournalEntrySummary {
  body: string;
  linkedTasks: string[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const YEAR_RE = /^\d{4}$/;

function yearOf(date: string): string {
  return date.slice(0, 4);
}

function journalFilePath(workspacePath: string, date: string): string {
  return path.join(workspacePath, 'journal', yearOf(date), `${date}.md`);
}

function journalRelPath(date: string): string {
  return path.join('journal', yearOf(date), `${date}.md`);
}

function validateDate(year: string, date: string): void {
  if (!DATE_RE.test(date)) throw new JournalServiceError(`invalid date "${date}", expected YYYY-MM-DD`, 400);
  if (yearOf(date) !== year) throw new JournalServiceError(`year "${year}" does not match date "${date}"`, 400);
}

function emptyEntry(date: string): JournalEntry {
  return { date, frontmatter: { date, tags: [], linkedTasks: [] }, body: '' };
}

function dedupe(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Reads one day's entry directly from disk. Returns a default, unpersisted
 * empty entry if the file doesn't exist yet rather than 404ing — the
 * frontend's journal day page (and "+ log to today") needs something
 * editable to show for any date, and creating a file for every date someone
 * merely opens would spam empty commits. Nothing is written until an actual
 * `putJournalEntry`/`linkTask`.
 */
export function getJournalEntry(workspacePath: string, year: string, date: string): JournalEntry {
  validateDate(year, date);
  const filePath = journalFilePath(workspacePath, date);
  if (!fs.existsSync(filePath)) return emptyEntry(date);
  const parsed = parseJournalFile(fs.readFileSync(filePath, 'utf8'));
  return { date, frontmatter: parsed.frontmatter, body: parsed.body };
}

/** Task titles for the generated "Linked tasks" block, read from the project
 * files (not the index) so they're current. A link whose task is gone shows
 * its bare id. */
function linkedTitles(workspacePath: string, ids: string[]): string[] {
  if (ids.length === 0) return [];
  const byId = new Map<string, string>();
  for (const project of listProjects(workspacePath)) for (const task of project.tasks) byId.set(task.id, task.text);
  return ids.map((id) => byId.get(id) ?? id);
}

function writeJournalFile(workspacePath: string, date: string, parsed: ParsedJournalFile, origin: string, message: string): void {
  const filePath = journalFilePath(workspacePath, date);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, serializeJournalFile(parsed, linkedTitles(workspacePath, parsed.frontmatter.linkedTasks)), 'utf8');
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[journal] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
  commitChange(workspacePath, { origin, message, paths: [journalRelPath(date)] });
}

export interface PutJournalInput extends EditGuard {
  tags?: string[];
  linkedTasks?: string[];
  body?: string;
}

/** `GET /api/journal/:year/:date/raw` — the file's exact text (empty string
 * when there's no file yet), unparsed. Exists so an entry whose frontmatter
 * can't be parsed can still be shown and fixed in the app. */
export function getJournalRaw(workspacePath: string, year: string, date: string): string {
  validateDate(year, date);
  const filePath = journalFilePath(workspacePath, date);
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
}

/** `PUT /api/journal/:year/:date/raw` — writes `content` verbatim, but only
 * once it parses (still-broken frontmatter → the same 422, nothing
 * written). Same as notes.ts's `putNoteRaw`. */
export const putJournalRaw = locked(function putJournalRaw(workspacePath: string, year: string, date: string, content: string, origin = 'api'): JournalEntry {
  validateDate(year, date);
  if (typeof content !== 'string') throw new JournalServiceError('content must be a string', 400);
  const parsed = parseJournalFile(content);
  const filePath = journalFilePath(workspacePath, date);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[journal] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
  commitChange(workspacePath, { origin, message: `fix_journal_file ${date}`, paths: [journalRelPath(date)] });
  return { date, frontmatter: parsed.frontmatter, body: parsed.body };
});

/** `PUT /api/journal/:year/:date` — full-replace of the given fields (PLAN.md
 * "PUT accepts linkedTasks full-replace"); fields omitted from the input
 * keep whatever the entry already had (or the default, if new). */
export const putJournalEntry = locked(function putJournalEntry(workspacePath: string, year: string, date: string, edit: PutJournalInput, origin = 'api'): JournalEntry {
  validateDate(year, date);
  const existing = getJournalEntry(workspacePath, year, date);
  const { tags, linkedTasks } = existing.frontmatter;
  const input = guardEdit('This journal entry', edit, { tags, linkedTasks, body: existing.body }, existing);
  const frontmatter: JournalFrontmatter = {
    date,
    tags: input.tags ?? existing.frontmatter.tags,
    linkedTasks: dedupe(input.linkedTasks ?? existing.frontmatter.linkedTasks),
  };
  const body = input.body ?? existing.body;
  // Milestone 31 ("Encryption"): an agent can't read an encrypted token, so
  // it can't legitimately rewrite or drop one either — the app UI (origin
  // 'api') is still free to, since that's where the user edits them.
  if (isMcpOrigin(origin) && missingEncryptedTokens(existing.body, body).length > 0) {
    throw new JournalServiceError(ENCRYPTED_TOKEN_GUARD_MESSAGE, 409);
  }

  writeJournalFile(workspacePath, date, { frontmatter, body }, origin, `upsert_journal_entry ${date}`);
  return { date, frontmatter, body };
});

/** `POST /api/journal/:year/:date/append` — adds `text` as its own
 * paragraph at the end of the day's body, creating the file if needed (the
 * Dashboard's "Save to journal" quote button, milestone 36). Server-side
 * rather than a client get-then-PUT so it can't clobber an edit made in
 * between. Idempotent: a no-op (no write/commit) if the body already
 * contains `text` verbatim. */
export const appendToJournalBody = locked(function appendToJournalBody(workspacePath: string, year: string, date: string, text: string, origin = 'api'): JournalEntry {
  validateDate(year, date);
  if (typeof text !== 'string' || text.trim() === '') throw new JournalServiceError('text must be a non-empty string', 400);
  const block = text.trim();
  const existing = getJournalEntry(workspacePath, year, date);
  if (existing.body.includes(block)) return existing;

  const trimmed = existing.body.replace(/\s+$/, '');
  const body = trimmed === '' ? `${block}\n` : `${trimmed}\n\n${block}\n`;
  writeJournalFile(workspacePath, date, { frontmatter: existing.frontmatter, body }, origin, `append_journal_entry ${date}`);
  return { date, frontmatter: existing.frontmatter, body };
});

/** The day's plan (milestone 45): replaces what's under `## Plan` in the
 * body, creating the entry or the heading if missing and leaving the rest of
 * the body untouched (lib/markdown/planSection.ts). Empty `markdown` removes
 * the section. No write (and no commit) when nothing would change, so a
 * cleared plan on a day with no file never creates one. An MCP write that
 * would drop an encrypted token is refused, as for every journal write. */
export const setDailyPlan = locked(function setDailyPlan(workspacePath: string, date: string, markdown: string, origin = 'api'): JournalEntry & { plan: string | null } {
  validateDate(yearOf(date), date);
  if (typeof markdown !== 'string') throw new JournalServiceError('markdown must be a string', 400);
  const existing = getJournalEntry(workspacePath, yearOf(date), date);
  const body = replacePlan(existing.body, markdown);
  if (body === existing.body) return { ...existing, plan: extractPlan(body) };
  if (isMcpOrigin(origin) && missingEncryptedTokens(existing.body, body).length > 0) {
    throw new JournalServiceError(ENCRYPTED_TOKEN_GUARD_MESSAGE, 409);
  }
  writeJournalFile(workspacePath, date, { frontmatter: existing.frontmatter, body }, origin, `set_daily_plan ${date}`);
  return { date, frontmatter: existing.frontmatter, body, plan: extractPlan(body) };
});

/** `POST /api/journal/:year/:date/links/:taskId` — idempotent add, and
 * auto-creates the day's file if it doesn't exist yet (PLAN.md). A no-op
 * (no write/reindex/commit) if already linked. */
export const linkTask = locked(function linkTask(workspacePath: string, year: string, date: string, taskId: string, origin = 'api'): JournalEntry {
  validateDate(year, date);
  const existing = getJournalEntry(workspacePath, year, date);
  if (existing.frontmatter.linkedTasks.includes(taskId)) return existing;

  const frontmatter: JournalFrontmatter = { ...existing.frontmatter, linkedTasks: [...existing.frontmatter.linkedTasks, taskId] };
  writeJournalFile(workspacePath, date, { frontmatter, body: existing.body }, origin, `link_task ${taskId} to ${date}`);
  return { date, frontmatter, body: existing.body };
});

/** `DELETE /api/journal/:year/:date/links/:taskId` — idempotent remove. A
 * no-op if the entry doesn't exist yet or the task isn't linked; there's
 * nothing to remove either way, so this never needs to create a file. */
export const unlinkTask = locked(function unlinkTask(workspacePath: string, year: string, date: string, taskId: string, origin = 'api'): JournalEntry {
  validateDate(year, date);
  const existing = getJournalEntry(workspacePath, year, date);
  if (!existing.frontmatter.linkedTasks.includes(taskId)) return existing;

  const frontmatter: JournalFrontmatter = {
    ...existing.frontmatter,
    linkedTasks: existing.frontmatter.linkedTasks.filter((id) => id !== taskId),
  };
  writeJournalFile(workspacePath, date, { frontmatter, body: existing.body }, origin, `unlink_task ${taskId} from ${date}`);
  return { date, frontmatter, body: existing.body };
});

/** Rewrites the "Linked tasks" block of every journal entry linking `taskId`
 * after the task is renamed or deleted, as a single commit. Entries whose
 * file wouldn't change are left alone. */
export const refreshLinkedTaskTitles = locked(function refreshLinkedTaskTitles(workspacePath: string, taskId: string, origin = 'api'): void {
  const changed: string[] = [];
  for (const date of queryJournalLinksForTask(workspacePath, taskId)) {
    const filePath = journalFilePath(workspacePath, date);
    if (!fs.existsSync(filePath)) continue;
    let parsed: ParsedJournalFile;
    try {
      parsed = parseJournalFile(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      if (!(err instanceof FrontmatterParseError)) throw err;
      continue;
    }
    const next = serializeJournalFile(parsed, linkedTitles(workspacePath, parsed.frontmatter.linkedTasks));
    if (next === fs.readFileSync(filePath, 'utf8')) continue;
    fs.writeFileSync(filePath, next, 'utf8');
    changed.push(journalRelPath(date));
  }
  if (changed.length === 0) return;
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[journal] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
  commitChange(workspacePath, { origin, message: `refresh_linked_titles ${taskId}`, paths: changed });
});

/** `GET /api/journal/:year` — the one aggregate view here; reads from the
 * index rather than walking `journal/<year>/*.md` directly (PLAN.md "which
 * reads go where"). */
export function listJournalYear(workspacePath: string, year: string): JournalEntrySummary[] {
  if (!YEAR_RE.test(year)) throw new JournalServiceError(`invalid year "${year}", expected YYYY`, 400);
  const db = openIndexDb(workspacePath);
  try {
    const rows = db.prepare('SELECT date, has_body, tags FROM journal_entries WHERE year = ? ORDER BY date').all(year) as {
      date: string;
      has_body: number;
      tags: string;
    }[];
    return rows.map((r) => ({ date: r.date, hasBody: r.has_body === 1, tags: JSON.parse(r.tags) as string[] }));
  } finally {
    db.close();
  }
}

/** `GET /api/journal/:year/full` — every day in the year that has a file,
 * body included (unlike `listJournalYear`, whose index-backed summary is
 * cheap precisely because it omits body). Backs CalendarPage's "show all
 * journal entries" list, which needs the actual text to preview/expand, so
 * this reads the year's files directly off disk rather than the index — the
 * index only ever caches hasBody/tags, never body text, and per PLAN.md the
 * index must never be required to interpret vault content correctly. Bounded
 * to at most ~366 small files, so a plain synchronous read of all of them is
 * fine. */
export function listJournalYearFull(workspacePath: string, year: string): JournalEntryFull[] {
  if (!YEAR_RE.test(year)) throw new JournalServiceError(`invalid year "${year}", expected YYYY`, 400);
  const yearDir = path.join(workspacePath, 'journal', year);
  if (!fs.existsSync(yearDir)) return [];
  const files = fs.readdirSync(yearDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f));
  const entries: JournalEntryFull[] = [];
  for (const file of files) {
    const date = file.slice(0, -'.md'.length);
    let parsed: ParsedJournalFile;
    try {
      parsed = parseJournalFile(fs.readFileSync(path.join(yearDir, file), 'utf8'));
    } catch (err) {
      // One broken entry mustn't blank the whole year's list — opening that
      // day still reports why (same as projects.ts's listProjects).
      if (!(err instanceof FrontmatterParseError)) throw err;
      console.warn(`[journal] skipping unparsable journal file ${journalRelPath(date)}: ${err.message}`);
      continue;
    }
    entries.push({ date, hasBody: parsed.body.trim().length > 0, tags: parsed.frontmatter.tags, body: parsed.body, linkedTasks: parsed.frontmatter.linkedTasks });
  }
  entries.sort((a, b) => (a.date < b.date ? -1 : 1));
  return entries;
}
