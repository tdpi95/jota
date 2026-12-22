// Memory service (milestone 44, PLAN.md "Memory") — the one implementation
// routes/memory.ts and the MCP memory tools call. One small markdown file per
// durable fact at `memory/<slug>.md`; the write path mirrors services/notes.ts
// (write the file, reconcile the index best-effort, one git commit).
//
// What makes a memory "recallable" (returned by recall and the briefing):
// active (not a pending proposal), not superseded by an *active* memory, not
// past its `validUntil`. Privacy (#private, excluded projects) is applied on
// top by services/privacy.ts for MCP callers only.

import fs from 'node:fs';
import path from 'node:path';

import { markdownFile } from '../lib/vaultPaths.js';
import { didYouMean } from '../lib/didYouMean.js';
import { HttpError } from '../lib/httpError.js';
import { getAlertTimeZone, zonedNow } from '../lib/alerts/clock.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import { queryAllMemories, queryMemoryCandidates, type IndexedMemory } from '../lib/index/queries.js';
import { isMemoryType, parseMemoryFile, serializeMemoryFile, type ParsedMemoryFile } from '../lib/markdown/memory.js';
import { ENCRYPTED_TOKEN_GUARD_MESSAGE, isMcpOrigin, missingEncryptedTokens } from '../lib/markdown/encrypted.js';
import { slugify } from '../lib/slug.js';
import { commitChange } from '../lib/vaultGit.js';
import type { MemoryFrontmatter, MemoryType } from '../types.js';
import { locked } from '../lib/vaultLock.js';
import { guardEdit, type EditGuard } from '../lib/editGuard.js';

export class MemoryServiceError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'MemoryServiceError';
  }
}

export interface Memory {
  slug: string;
  frontmatter: MemoryFrontmatter;
  body: string;
}

/** A list row: the index entry plus the state recall uses. */
export interface MemoryListItem extends IndexedMemory {
  /** Slug of the active memory that replaces this one, if any. */
  supersededBy: string | null;
  /** `validUntil` is before today (in the alert time zone). */
  expired: boolean;
  /** Returned by recall: active, not superseded, not expired. */
  recallable: boolean;
}

export interface MemoryInput {
  type?: string;
  description?: string;
  body?: string;
  tags?: string[];
  supersedes?: string | null;
  validUntil?: string | null;
}

export interface UpdateMemoryInput extends MemoryInput, EditGuard {
  /** Explicit rename of the file, like notes' `newSlug`. */
  newSlug?: string;
}

/** Who is writing: `source` goes in the file, `origin` tags the commit. */
export interface MemoryWriter {
  source: string;
  origin: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DESCRIPTION_MAX = 200;

// ---------------------------------------------------------------- files

function memoryDir(workspacePath: string): string {
  return path.join(workspacePath, 'memory');
}

function memoryFilePath(workspacePath: string, slug: string): string {
  return markdownFile(memoryDir(workspacePath), slug);
}

function memoryRelPath(slug: string): string {
  return path.join('memory', `${slug}.md`);
}

function listSlugs(workspacePath: string): string[] {
  const dir = memoryDir(workspacePath);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.md') && fs.statSync(path.join(dir, f)).isFile())
    .map((f) => f.slice(0, -'.md'.length));
}

function notFound(workspacePath: string, slug: string): MemoryServiceError {
  const suggestions = didYouMean(slug, listSlugs(workspacePath));
  const hint = suggestions.length > 0 ? ` — did you mean: ${suggestions.join(', ')}?` : '';
  return new MemoryServiceError(`no memory with slug "${slug}"${hint}`, 404);
}

function loadMemoryFile(workspacePath: string, slug: string): ParsedMemoryFile {
  const filePath = memoryFilePath(workspacePath, slug);
  if (!fs.existsSync(filePath)) throw notFound(workspacePath, slug);
  return parseMemoryFile(fs.readFileSync(filePath, 'utf8'));
}

function reconcile(workspacePath: string): void {
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[memory] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
}

/** Writes and/or removes memory files, then one commit for all of them. */
function commitFiles(
  workspacePath: string,
  writes: { slug: string; parsed: ParsedMemoryFile }[],
  removes: string[],
  origin: string,
  message: string,
): void {
  fs.mkdirSync(memoryDir(workspacePath), { recursive: true });
  for (const { slug, parsed } of writes) fs.writeFileSync(memoryFilePath(workspacePath, slug), serializeMemoryFile(parsed), 'utf8');
  for (const slug of removes) fs.rmSync(memoryFilePath(workspacePath, slug), { force: true });
  reconcile(workspacePath);
  commitChange(workspacePath, { origin, message, paths: [...writes.map((w) => memoryRelPath(w.slug)), ...removes.map(memoryRelPath)] });
}

/** ASCII slug from a description: Vietnamese diacritics folded first, so
 * "Thích câu trả lời ngắn" becomes `thich-cau-tra-loi-ngan`, cut at a word
 * boundary near 60 characters, `-2`/`-3` on collision. */
function uniqueSlug(workspacePath: string, description: string): string {
  const folded = description.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  let base = slugify(folded);
  if (base.length > 60) base = base.slice(0, 60).replace(/-[^-]*$/, '') || base.slice(0, 60);
  base = base || 'memory';
  const existing = new Set(listSlugs(workspacePath));
  if (!existing.has(base)) return base;
  let n = 2;
  while (existing.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// ---------------------------------------------------------------- validation

/** Patterns that look like credentials. `remember` refuses them: a memory is
 * read by every connected assistant and sent to its provider. */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic style keys
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
  /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, // Telegram bot token
  /\b(password|passwd|pwd|mật khẩu|api[_ -]?key|secret|token)\b\s*[:=]\s*\S{6,}/i,
];

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

const SECRET_MESSAGE =
  'This looks like a password, API key or token. Memories are read by every connected assistant, so secrets are never stored: ' +
  'leave the secret out and remember only where it is kept (e.g. "the staging DB password is in 1Password").';

function cleanDescription(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new MemoryServiceError('description is required: give a one-line description of the fact (it is what the recall briefing lists)', 400);
  }
  const description = value.trim();
  if (/[\r\n]/.test(description)) {
    throw new MemoryServiceError('description must be one line; put longer context in body', 400);
  }
  if (description.length > DESCRIPTION_MAX) {
    throw new MemoryServiceError(`description is ${description.length} characters; keep it to one line under ${DESCRIPTION_MAX} and put the rest in body`, 400);
  }
  return description;
}

function cleanType(value: unknown, fallback?: MemoryType): MemoryType {
  if (value === undefined && fallback) return fallback;
  if (!isMemoryType(value)) {
    throw new MemoryServiceError('type must be one of profile, preference, fact, decision, reference', 400);
  }
  return value;
}

function cleanValidUntil(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !DATE_RE.test(value)) throw new MemoryServiceError('validUntil must be YYYY-MM-DD', 400);
  return value;
}

function cleanTags(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new MemoryServiceError('tags must be an array of strings', 400);
  return [...new Set(value.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean))];
}

function checkSupersedes(workspacePath: string, value: unknown, self?: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new MemoryServiceError('supersedes must be a memory slug', 400);
  if (value === self) throw new MemoryServiceError('a memory cannot supersede itself', 400);
  if (!fs.existsSync(memoryFilePath(workspacePath, value))) throw notFound(workspacePath, value);
  return value;
}

function checkSecrets(...texts: (string | undefined)[]): void {
  if (texts.some((t) => t && looksLikeSecret(t))) throw new MemoryServiceError(SECRET_MESSAGE, 400);
}

// ---------------------------------------------------------------- reads

/** Today in the alert time zone (OS zone in local mode). */
export function memoryToday(): string {
  return zonedNow(getAlertTimeZone()).date;
}

function withState(memories: IndexedMemory[], today: string): MemoryListItem[] {
  const supersededBy = new Map<string, string>();
  for (const m of memories) {
    if (m.status === 'active' && m.supersedes && !m.proposal) supersededBy.set(m.supersedes, m.slug);
  }
  return memories.map((m) => {
    const by = supersededBy.get(m.slug) ?? null;
    const expired = m.validUntil !== null && m.validUntil < today;
    return { ...m, supersededBy: by, expired, recallable: m.status === 'active' && !by && !expired };
  });
}

export interface ListMemoriesFilter {
  type?: string;
  source?: string;
  status?: 'active' | 'pending';
  tag?: string;
}

/** `GET /api/memory`, `list_memories`: every memory with its recall state,
 * most recently updated first. Reads the index. */
export function listMemories(workspacePath: string, filter: ListMemoriesFilter = {}): MemoryListItem[] {
  return withState(queryAllMemories(workspacePath), memoryToday()).filter(
    (m) =>
      (!filter.type || m.type === filter.type) &&
      (!filter.source || m.source === filter.source) &&
      (!filter.status || m.status === filter.status) &&
      (!filter.tag || m.tags.includes(filter.tag)),
  );
}

/** Memories recall may return, before privacy. */
export function recallableMemories(workspacePath: string): MemoryListItem[] {
  return listMemories(workspacePath).filter((m) => m.recallable);
}

/** `GET /api/memory/:slug`, `get_memory` — straight from the file. */
export function getMemory(workspacePath: string, slug: string): Memory {
  const parsed = loadMemoryFile(workspacePath, slug);
  return { slug, frontmatter: parsed.frontmatter, body: parsed.body };
}

// ---------------------------------------------------------------- duplicate check

const STOPWORDS = new Set(
  (
    'the a an and or but of to in on at for with from by is are was were be been it its this that these those as ' +
    'i me my we our you your he she they them their user users prefers prefer likes like wants want uses use not no ' +
    'la va cua cho voi nhung cac mot nay do khi thi duoc khong co de trong tren'
  ).split(' '),
);

function significantWords(text: string): string[] {
  const folded = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase();
  return [...new Set(folded.split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)))];
}

/** Existing memories that look like the same fact: an active or pending one
 * sharing at least two significant words, or most of the shorter one's. */
export function findRelatedMemories(workspacePath: string, description: string, body = ''): MemoryListItem[] {
  const words = significantWords(`${description} ${body}`);
  if (words.length === 0) return [];
  const all = new Map(listMemories(workspacePath).map((m) => [m.slug, m]));
  const wanted = new Set(significantWords(description));
  const related: { m: MemoryListItem; shared: number }[] = [];
  for (const candidate of queryMemoryCandidates(workspacePath, words)) {
    const item = all.get(candidate.slug);
    if (!item || item.supersededBy || item.proposal) continue;
    const theirs = significantWords(`${candidate.description} ${candidate.tags.join(' ')}`);
    const shared = theirs.filter((w) => wanted.has(w)).length;
    const smaller = Math.min(wanted.size, theirs.length) || 1;
    if (shared >= 2 || shared / smaller >= 0.6) related.push({ m: item, shared });
  }
  return related.sort((a, b) => b.shared - a.shared).slice(0, 3).map((r) => r.m);
}

// ---------------------------------------------------------------- writes

function newFrontmatter(
  workspacePath: string,
  input: MemoryInput,
  writer: MemoryWriter,
  status: 'active' | 'pending',
): MemoryFrontmatter {
  const now = new Date().toISOString();
  return {
    type: cleanType(input.type),
    description: cleanDescription(input.description),
    created: now,
    updated: now,
    source: writer.source,
    tags: cleanTags(input.tags),
    supersedes: checkSupersedes(workspacePath, input.supersedes),
    validUntil: cleanValidUntil(input.validUntil),
    status,
  };
}

export type RememberResult =
  | { created: true; memory: Memory }
  | { created: false; related: MemoryListItem[]; message: string };

/**
 * `remember` / `POST /api/memory`. Unless `force`, it first looks for
 * memories that seem to hold the same fact and, if it finds any, writes
 * nothing and returns them, so the caller updates one instead of piling up
 * near-copies. `pending` writes a proposal for the inbox (propose scope).
 */
export const createMemory = locked(function createMemory(
  workspacePath: string,
  input: MemoryInput,
  writer: MemoryWriter,
  opts: { force?: boolean; pending?: boolean } = {},
): RememberResult {
  const frontmatter = newFrontmatter(workspacePath, input, writer, opts.pending ? 'pending' : 'active');
  const body = input.body ?? '';
  checkSecrets(frontmatter.description, body);
  if (!opts.force) {
    const related = findRelatedMemories(workspacePath, frontmatter.description, body).filter((m) => m.slug !== frontmatter.supersedes);
    if (related.length > 0) {
      return {
        created: false,
        related,
        message:
          'Nothing was written: these memories look related. Update one of them with update_memory, replace one by calling ' +
          'remember again with `supersedes` set to its slug (the old one stays as history), or call remember again with ' +
          '`force: true` if this is genuinely a new fact.',
      };
    }
  }
  const slug = uniqueSlug(workspacePath, frontmatter.description);
  const parsed = { frontmatter, body };
  commitFiles(workspacePath, [{ slug, parsed }], [], writer.origin, `${opts.pending ? 'propose_memory' : 'remember'} ${slug}`);
  return { created: true, memory: { slug, frontmatter, body } };
});

/** Applies `input` to `parsed` in place; fields left out keep their value. */
function applyUpdate(workspacePath: string, slug: string, parsed: ParsedMemoryFile, edit: UpdateMemoryInput, origin: string): void {
  const fm = parsed.frontmatter;
  const { type, description, tags, validUntil, supersedes } = fm;
  const input = guardEdit('This memory', edit, { type, description, tags, validUntil, supersedes, body: parsed.body }, { slug, frontmatter: fm, body: parsed.body });
  if (input.type !== undefined) fm.type = cleanType(input.type);
  if (input.description !== undefined) fm.description = cleanDescription(input.description);
  if (input.tags !== undefined) fm.tags = cleanTags(input.tags);
  if (input.validUntil !== undefined) fm.validUntil = cleanValidUntil(input.validUntil);
  if (input.supersedes !== undefined) fm.supersedes = checkSupersedes(workspacePath, input.supersedes, slug);
  if (input.body !== undefined) {
    if (isMcpOrigin(origin) && missingEncryptedTokens(parsed.body, input.body).length > 0) {
      throw new MemoryServiceError(ENCRYPTED_TOKEN_GUARD_MESSAGE, 409);
    }
    parsed.body = input.body;
  }
  checkSecrets(fm.description, parsed.body);
}

/** `update_memory` / `PATCH /api/memory/:slug`: edits in place. */
export const updateMemory = locked(function updateMemory(workspacePath: string, slug: string, input: UpdateMemoryInput, writer: MemoryWriter): Memory {
  const parsed = loadMemoryFile(workspacePath, slug);
  applyUpdate(workspacePath, slug, parsed, input, writer.origin);
  parsed.frontmatter.source = writer.source;
  parsed.frontmatter.updated = new Date().toISOString();

  let target = slug;
  if (input.newSlug !== undefined) {
    const sanitized = slugify(input.newSlug);
    if (!sanitized) throw new MemoryServiceError('filename cannot be empty', 400);
    if (sanitized !== slug) {
      if (fs.existsSync(memoryFilePath(workspacePath, sanitized))) {
        throw new MemoryServiceError(`a memory with filename "${sanitized}" already exists`, 409);
      }
      target = sanitized;
    }
  }
  const message = target !== slug ? `rename_memory ${slug} -> ${target}` : `update_memory ${slug}`;
  commitFiles(workspacePath, [{ slug: target, parsed }], target !== slug ? [slug] : [], writer.origin, message);
  return { slug: target, frontmatter: parsed.frontmatter, body: parsed.body };
});

/** `forget` / `DELETE /api/memory/:slug`: removes the file (git keeps it). */
export const deleteMemory = locked(function deleteMemory(workspacePath: string, slug: string, writer: Pick<MemoryWriter, 'origin'>): void {
  if (!fs.existsSync(memoryFilePath(workspacePath, slug))) throw notFound(workspacePath, slug);
  commitFiles(workspacePath, [], [slug], writer.origin, `forget ${slug}`);
});

// ---------------------------------------------------------------- proposals (propose scope)

/** An update under propose scope: a pending copy with the change applied,
 * superseding the original. Approving it makes it the active memory and the
 * original history. */
export const proposeUpdate = locked(function proposeUpdate(workspacePath: string, slug: string, input: UpdateMemoryInput, writer: MemoryWriter): Memory {
  const original = loadMemoryFile(workspacePath, slug);
  if (original.frontmatter.status === 'pending') {
    throw new MemoryServiceError(`"${slug}" is itself a pending proposal; it can only be approved or rejected in the Memory page`, 409);
  }
  const parsed: ParsedMemoryFile = { frontmatter: { ...original.frontmatter, tags: [...original.frontmatter.tags] }, body: original.body };
  applyUpdate(workspacePath, slug, parsed, { ...input, supersedes: undefined }, writer.origin);
  const now = new Date().toISOString();
  Object.assign(parsed.frontmatter, { created: now, updated: now, source: writer.source, status: 'pending', supersedes: slug });
  const target = uniqueSlug(workspacePath, parsed.frontmatter.description);
  commitFiles(workspacePath, [{ slug: target, parsed }], [], writer.origin, `propose_memory ${target} (update ${slug})`);
  return { slug: target, frontmatter: parsed.frontmatter, body: parsed.body };
});

/** A forget under propose scope: a pending deletion marker. */
export const proposeForget = locked(function proposeForget(workspacePath: string, slug: string, writer: MemoryWriter): Memory {
  const original = loadMemoryFile(workspacePath, slug);
  if (original.frontmatter.status === 'pending') {
    throw new MemoryServiceError(`"${slug}" is itself a pending proposal; it can only be approved or rejected in the Memory page`, 409);
  }
  const now = new Date().toISOString();
  const frontmatter: MemoryFrontmatter = {
    type: original.frontmatter.type,
    description: `Forget: ${original.frontmatter.description}`.slice(0, DESCRIPTION_MAX),
    created: now,
    updated: now,
    source: writer.source,
    tags: [],
    supersedes: slug,
    validUntil: null,
    status: 'pending',
    proposal: 'forget',
  };
  const target = uniqueSlug(workspacePath, `forget ${slug}`);
  commitFiles(workspacePath, [{ slug: target, parsed: { frontmatter, body: '' } }], [], writer.origin, `propose_forget ${slug}`);
  return { slug: target, frontmatter, body: '' };
});

function loadPending(workspacePath: string, slug: string): ParsedMemoryFile {
  const parsed = loadMemoryFile(workspacePath, slug);
  if (parsed.frontmatter.status !== 'pending') throw new MemoryServiceError(`"${slug}" is not a pending proposal`, 409);
  return parsed;
}

/** `POST /api/memory/:slug/approve`: one commit. A forget marker deletes
 * itself and the memory it names; anything else becomes active. */
export const approveMemory = locked(function approveMemory(workspacePath: string, slug: string, origin = 'api'): Memory | null {
  const parsed = loadPending(workspacePath, slug);
  const target = parsed.frontmatter.supersedes;
  if (parsed.frontmatter.proposal === 'forget') {
    const removes = [slug, ...(target && fs.existsSync(memoryFilePath(workspacePath, target)) ? [target] : [])];
    commitFiles(workspacePath, [], removes, origin, `approve_forget ${target ?? slug}`);
    return null;
  }
  parsed.frontmatter.status = 'active';
  parsed.frontmatter.updated = new Date().toISOString();
  commitFiles(workspacePath, [{ slug, parsed }], [], origin, `approve_memory ${slug}`);
  return { slug, frontmatter: parsed.frontmatter, body: parsed.body };
});

/** `POST /api/memory/:slug/reject`: deletes the proposal. */
export const rejectMemory = locked(function rejectMemory(workspacePath: string, slug: string, origin = 'api'): void {
  loadPending(workspacePath, slug);
  commitFiles(workspacePath, [], [slug], origin, `reject_memory ${slug}`);
});
