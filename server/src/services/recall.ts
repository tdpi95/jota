// recall (milestone 44, PLAN.md "Memory" → Tools shaped for recall): what an
// assistant reads at the start of a conversation, and memory-first search.
// Always applies MCP privacy — these exist for agents.

import fs from 'node:fs';
import path from 'node:path';

import { stripEncryptedTokens } from '../lib/markdown/encrypted.js';
import { withoutPlan } from '../lib/markdown/planSection.js';
import type { SearchContentType, SearchResult } from '../lib/index/queries.js';
import type { MemoryType } from '../types.js';
import { getJournalEntry, listJournalYear } from './journal.js';
import { getMemory, memoryToday, recallableMemories } from './memory.js';
import { filterMemories, filterSearchResults, filterTasks, hasPrivateTag, visibleProjects, type McpPrivacy } from './privacy.js';
import { searchEverything } from './search.js';
import { listOpenTasks } from './tasks.js';

/** ~3k tokens of JSON: cheap enough to call at the start of every conversation. */
export const BRIEFING_MAX_CHARS = 12_000;

const TYPE_ORDER: MemoryType[] = ['profile', 'preference', 'decision', 'fact', 'reference'];

export interface BriefingMemory {
  slug: string;
  type: MemoryType;
  description: string;
  validUntil?: string;
}

export interface BriefingTask {
  id: string;
  projectSlug: string;
  text: string;
  due?: string;
}

export interface Briefing {
  today: string;
  /** Every recallable memory, `profile` and `preference` first; bodies left out. */
  memories: BriefingMemory[];
  projects: { slug: string; name: string; group: string; description: string }[];
  tasks: { doing: BriefingTask[]; dueOrOverdue: BriefingTask[]; otherOpenCount: number };
  journal: { date: string; firstLine: string }[];
  /** How many items of each kind were cut to stay under the size cap. */
  omitted?: Partial<Record<'memories' | 'projects' | 'tasks' | 'journal', number>>;
  more: string;
}

const MORE =
  'Call recall with a query to search memories and the rest of the vault (memories first, with their full text); ' +
  'get_memory for one memory; get_project, get_journal_entry, list_open_tasks and get_task_summary for details. ' +
  'Save durable facts, preferences and decisions the user states with remember; prefer update_memory to a new memory.';

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function firstLine(body: string): string {
  // The day's `## Plan` (milestone 45) isn't what the day was about.
  const line = stripEncryptedTokens(withoutPlan(body))
    .split('\n')
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find((l) => l !== '');
  return oneLine(line ?? '', 160);
}

function recentJournal(workspacePath: string, today: string, count: number): { date: string; firstLine: string }[] {
  // Newest year folder first, stopping once `count` days are found.
  let years: string[] = [];
  try {
    years = fs
      .readdirSync(path.join(workspacePath, 'journal'))
      .filter((y) => /^\d{4}$/.test(y) && y <= today.slice(0, 4))
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const out: { date: string; firstLine: string }[] = [];
  for (const year of years) {
    if (out.length >= count) break;
    const days = listJournalYear(workspacePath, year)
      .filter((d) => d.hasBody && d.date <= today && !hasPrivateTag(d.tags))
      .sort((a, b) => b.date.localeCompare(a.date));
    for (const day of days) {
      if (out.length >= count) break;
      try {
        const line = firstLine(getJournalEntry(workspacePath, day.date.slice(0, 4), day.date).body);
        if (line) out.push({ date: day.date, firstLine: line });
      } catch {
        // an unreadable day is just left out
      }
    }
  }
  return out;
}

/** `recall()` with no query. */
export function buildBriefing(workspacePath: string, privacy: McpPrivacy, maxChars = BRIEFING_MAX_CHARS): Briefing {
  const today = memoryToday();

  const memories = filterMemories(recallableMemories(workspacePath))
    .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.updated.localeCompare(a.updated))
    .map((m): BriefingMemory & { updated: string } => ({
      slug: m.slug,
      type: m.type,
      description: m.description,
      ...(m.validUntil ? { validUntil: m.validUntil } : {}),
      updated: m.updated,
    }));

  const projects = visibleProjects(privacy, workspacePath)
    .filter((p) => !p.frontmatter.archived)
    .map((p) => ({ slug: p.slug, name: p.frontmatter.name, group: p.frontmatter.group, description: oneLine(p.frontmatter.description.split('\n')[0] ?? '', 120) }));

  const open = filterTasks(privacy, listOpenTasks(workspacePath));
  const toBrief = (t: (typeof open)[number]): BriefingTask => ({ id: t.id, projectSlug: t.projectSlug, text: oneLine(t.text, 140), ...(t.due ? { due: t.due } : {}) });
  const doing = open.filter((t) => t.status === 'doing').map(toBrief);
  const dueOrOverdue = open
    .filter((t) => t.status !== 'doing' && t.due !== null && t.due <= today)
    .sort((a, b) => (a.due ?? '').localeCompare(b.due ?? ''))
    .map(toBrief);
  const otherOpenCount = open.length - doing.length - dueOrOverdue.length;

  const briefing: Briefing = {
    today,
    memories: memories.map(({ updated: _updated, ...m }) => m),
    projects,
    tasks: { doing, dueOrOverdue, otherOpenCount },
    journal: recentJournal(workspacePath, today, 3),
    more: MORE,
  };

  // Over the cap: cut the least useful items first, oldest first within each.
  const omitted: NonNullable<Briefing['omitted']> = {};
  const count = (key: keyof NonNullable<Briefing['omitted']>) => (omitted[key] = (omitted[key] ?? 0) + 1);
  const size = () => JSON.stringify({ ...briefing, omitted }).length;
  const isCore = (type: MemoryType) => type === 'profile' || type === 'preference';
  // `memories` is ordered core types first and newest first within a type,
  // so the last non-core entry is the oldest of the least important type.
  const trimmers: (() => boolean)[] = [
    () => (briefing.journal.length > 0 ? (briefing.journal.pop(), count('journal'), true) : false),
    () => {
      const i = briefing.memories.map((m) => isCore(m.type)).lastIndexOf(false);
      return i >= 0 ? (briefing.memories.splice(i, 1), count('memories'), true) : false;
    },
    () => (briefing.projects.length > 0 ? (briefing.projects.pop(), count('projects'), true) : false),
    () => (briefing.tasks.dueOrOverdue.length > 0 ? (briefing.tasks.dueOrOverdue.shift(), count('tasks'), true) : false),
    () => (briefing.tasks.doing.length > 0 ? (briefing.tasks.doing.pop(), count('tasks'), true) : false),
    () => (briefing.memories.length > 0 ? (briefing.memories.pop(), count('memories'), true) : false),
  ];
  for (const trim of trimmers) {
    while (size() > maxChars && trim()) {
      // keep cutting this kind
    }
  }
  if (Object.keys(omitted).length > 0) briefing.omitted = omitted;
  return briefing;
}

export interface RecallQueryInput {
  query: string;
  types?: SearchContentType[];
  from?: string;
  to?: string;
}

export type RecallHit = SearchResult | (Extract<SearchResult, { type: 'memory' }> & { body: string });

/** `recall(query)`: search_everything, memories first, memory hits with their
 * full body, privacy applied, only recallable memories. */
export function recallQuery(workspacePath: string, privacy: McpPrivacy, input: RecallQueryInput): RecallHit[] {
  const recallable = new Set(recallableMemories(workspacePath).map((m) => m.slug));
  const results = filterSearchResults(privacy, searchEverything(workspacePath, input), recallable);
  const memories: RecallHit[] = [];
  const rest: RecallHit[] = [];
  for (const r of results) {
    if (r.type !== 'memory') {
      rest.push(r);
      continue;
    }
    let body = r.memory.body;
    try {
      body = getMemory(workspacePath, r.memory.slug).body;
    } catch {
      // keep the index copy
    }
    memories.push({ ...r, body });
  }
  return [...memories, ...rest];
}
