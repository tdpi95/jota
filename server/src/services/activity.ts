// The activity feed (milestone 46, PLAN.md "Activity feed"): every write is
// already a git commit whose subject starts with `[origin]`, so the feed is
// just the workspace's git log, parsed. No new storage.
//
// Subjects in use:
//   [api] <action> <target>             the app (you)
//   [mcp:<tool>] <action> <target>      an assistant; which one is the
//                                       `Jota-Client:` trailer, when present
//   [mcp:<client>:<tool>] …             the same, Phase 8's planned form
//   [reminder] …, [system] …            jota itself (alerts, initial commit)
//   Revert "<subject>"                  an undo ("This reverts commit <hash>.")
//   Merge …                             a git sync merge
// Anything else (a commit made by hand in a terminal) counts as you.

import { HttpError } from '../lib/httpError.js';
import { CLIENT_TRAILER, getActivityLog, isGitAvailable, type RawActivityCommit } from '../lib/vaultGit.js';
import { listMemories } from './memory.js';

export type ActivityActor = 'you' | 'assistant' | 'jota' | 'sync';
export type ActivityTargetKind = 'task' | 'project' | 'note' | 'journal' | 'memory' | 'attachment';

export interface ActivityTarget {
  kind: ActivityTargetKind;
  /** Task id, project/note/memory slug, journal date, or attachment path. */
  id: string;
  /** For a task: its project. */
  projectSlug?: string;
}

export interface ActivityItem {
  commit: string;
  /** ISO 8601 commit time. */
  time: string;
  actor: ActivityActor;
  /** The `[origin]` text as written (`api`, `mcp:update_task`, …), or
   * `revert` / `merge` / `manual` for commits without one. */
  origin: string;
  /** For an assistant: the MCP client's name (`claude-code`), or null for
   * commits made before clients were recorded. */
  client: string | null;
  /** For an assistant: the MCP tool. */
  tool: string | null;
  /** The first word of the message (`update_task`, `remember`, …), or
   * `revert` / `merge` / `commit`. */
  action: string;
  /** The message after `[origin]`, e.g. `update_task t_1a2b3c status todo→done (work)`. */
  summary: string;
  target: ActivityTarget | null;
  files: string[];
  /** For a revert: the commit it undid. */
  reverts: string | null;
  /** A later commit in the feed that undid this one. */
  undoneBy: string | null;
}

export interface ActivityQuery {
  /** Only commits at or after this time (ISO 8601). */
  since?: string;
  actor?: ActivityActor;
  client?: string;
  /** Default 100, at most 500. */
  limit?: number;
}

export interface ActivityResult {
  /** False when git isn't installed: there is no history to show. */
  available: boolean;
  items: ActivityItem[];
  /** Over the whole time window (before `actor`/`client`/`limit`): changes
   * per assistant, and how many were yours, jota's and sync's. */
  counts: { you: number; jota: number; sync: number; assistants: { client: string | null; count: number }[] };
  /** Memory proposals waiting in the Memory inbox (milestone 44). */
  pendingMemories: number;
}

const ORIGIN_RE = /^\[([^\]]+)\]\s*(.*)$/;
const REVERT_RE = /^Revert "(.*)"$/;
const REVERTS_HASH_RE = /This reverts commit ([0-9a-f]{7,40})/;
const TASK_ID_RE = /\b(t_[A-Za-z0-9]+)\b/;
const TRAILING_PROJECT_RE = /\(([a-z0-9][a-z0-9-]*)\)\s*$/;
const ACTORS: ActivityActor[] = ['you', 'assistant', 'jota', 'sync'];

function trailerClient(body: string): string | null {
  for (const line of body.split('\n')) {
    const m = new RegExp(`^${CLIENT_TRAILER}:\\s*(.+)$`, 'i').exec(line.trim());
    if (m) return m[1].trim();
  }
  return null;
}

function fileTarget(file: string): ActivityTarget | null {
  let m: RegExpExecArray | null;
  if ((m = /^projects\/([^/]+)\.md$/.exec(file))) return { kind: 'project', id: m[1] };
  if ((m = /^journal\/\d{4}\/(\d{4}-\d{2}-\d{2})\.md$/.exec(file))) return { kind: 'journal', id: m[1] };
  if ((m = /^notes\/([^/]+)\.md$/.exec(file))) return { kind: 'note', id: m[1] };
  if ((m = /^memory\/([^/]+)\.md$/.exec(file))) return { kind: 'memory', id: m[1] };
  if (file.startsWith('attachments/')) return { kind: 'attachment', id: file };
  return null;
}

function targetOf(summary: string, files: string[]): ActivityTarget | null {
  const task = TASK_ID_RE.exec(summary);
  if (task) {
    const fromMessage = TRAILING_PROJECT_RE.exec(summary)?.[1];
    const fromFile = files.map(fileTarget).find((t) => t?.kind === 'project')?.id;
    const projectSlug = fromMessage ?? fromFile;
    return { kind: 'task', id: task[1], ...(projectSlug ? { projectSlug } : {}) };
  }
  for (const file of files) {
    const target = fileTarget(file);
    if (target) return target;
  }
  return null;
}

/** One commit as a feed item. Exported for tests. */
export function parseActivityCommit(raw: RawActivityCommit): ActivityItem {
  const base = { commit: raw.hash, time: raw.date, files: raw.files, reverts: null, undoneBy: null, client: null, tool: null };

  const revert = REVERT_RE.exec(raw.subject);
  if (revert) {
    const inner = ORIGIN_RE.exec(revert[1]);
    const summary = inner ? inner[2] : revert[1];
    return {
      ...base,
      actor: 'you',
      origin: 'revert',
      action: 'revert',
      summary,
      target: targetOf(summary, raw.files),
      reverts: REVERTS_HASH_RE.exec(raw.body)?.[1] ?? null,
    };
  }

  const tagged = ORIGIN_RE.exec(raw.subject);
  if (!tagged) {
    const isMerge = raw.subject.startsWith('Merge ');
    return {
      ...base,
      actor: isMerge ? 'sync' : 'you',
      origin: isMerge ? 'merge' : 'manual',
      action: isMerge ? 'merge' : 'commit',
      summary: raw.subject,
      target: isMerge ? null : targetOf(raw.subject, raw.files),
    };
  }

  const [, origin, summary] = tagged;
  const action = summary.split(/\s+/)[0] || origin;
  const target = targetOf(summary, raw.files);
  if (origin.startsWith('mcp:')) {
    const parts = origin.split(':');
    const client = parts.length >= 3 ? parts[1] : trailerClient(raw.body);
    const tool = parts.length >= 3 ? parts.slice(2).join(':') : parts[1];
    return { ...base, actor: 'assistant', origin, client, tool: tool || null, action, summary, target };
  }
  const actor: ActivityActor = origin === 'api' ? 'you' : origin === 'reminder' || origin === 'system' ? 'jota' : 'you';
  return { ...base, actor, origin, action, summary, target };
}

/** `GET /api/vault/activity`. */
export function getActivity(workspacePath: string, query: ActivityQuery = {}): ActivityResult {
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 100), 1), 500);
  if (query.since !== undefined && Number.isNaN(Date.parse(query.since))) {
    throw new HttpError(`invalid since "${query.since}", expected an ISO 8601 time`, 400);
  }
  if (query.actor !== undefined && !ACTORS.includes(query.actor)) {
    throw new HttpError(`actor must be one of ${ACTORS.join(', ')}`, 400);
  }

  let pendingMemories = 0;
  try {
    pendingMemories = listMemories(workspacePath, { status: 'pending' }).length;
  } catch {
    // the index can be rebuilt; a count isn't worth failing the feed over
  }

  const counts: ActivityResult['counts'] = { you: 0, jota: 0, sync: 0, assistants: [] };
  if (!isGitAvailable()) return { available: false, items: [], counts, pendingMemories };

  // A date window reads every commit in it (counts need them all); without
  // one, enough to fill `limit` after filtering.
  const scan = query.since ? 5000 : Math.max(limit * 5, 500);
  const items = getActivityLog(workspacePath, { since: query.since, limit: scan }).map(parseActivityCommit);

  const byHash = new Map(items.map((item) => [item.commit, item]));
  for (const item of items) {
    if (!item.reverts) continue;
    const original = byHash.get(item.reverts) ?? items.find((i) => i.commit.startsWith(item.reverts!));
    if (original && !original.undoneBy) original.undoneBy = item.commit;
  }

  const perClient = new Map<string | null, number>();
  for (const item of items) {
    if (item.actor === 'assistant') perClient.set(item.client, (perClient.get(item.client) ?? 0) + 1);
    else counts[item.actor] += 1;
  }
  counts.assistants = [...perClient].map(([client, count]) => ({ client, count })).sort((a, b) => b.count - a.count || (a.client ?? '').localeCompare(b.client ?? ''));

  const filtered = items.filter(
    (item) => (!query.actor || item.actor === query.actor) && (query.client === undefined || item.client === query.client),
  );
  return { available: true, items: filtered.slice(0, limit), counts, pendingMemories };
}
