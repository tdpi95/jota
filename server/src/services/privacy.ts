// What agents may see (milestone 44, PLAN.md "Memory" → Privacy). Applied by
// the MCP tools only; the app's own UI ignores it.
//
// Hidden from every MCP read, search and briefing, and untouchable by MCP
// writes:
// - anything tagged `private` (task `#private`, or `private` in a note's,
//   journal entry's or memory's `tags`);
// - every project in the workspace's `mcpExcludedProjects` list (Settings →
//   Agent access), with all its tasks.
// A hidden item answers exactly like a missing one, and "did you mean"
// hints never name one.

import path from 'node:path';

import { HttpError } from '../lib/httpError.js';
import { queryAllMemories, queryAllNotes, queryTaskById, type IndexedTask, type SearchResult } from '../lib/index/queries.js';
import { readRegistry, writeRegistry } from '../lib/workspaces.js';
import type { Task } from '../types.js';
import { getJournalEntry, type JournalEntry } from './journal.js';
import type { LinkRef } from './links.js';
import type { MemoryListItem } from './memory.js';
import { getNote, type Note } from './notes.js';
import { getProject, listProjects, type ProjectSummary } from './projects.js';
import { getActiveWorkspaceOrThrow } from './workspaces.js';

export const PRIVATE_TAG = 'private';

export class PrivacyError extends HttpError {
  constructor(message: string, statusCode = 404) {
    super(message, statusCode);
    this.name = 'PrivacyError';
  }
}

export interface McpPrivacy {
  excludedProjects: Set<string>;
}

export function hasPrivateTag(tags: readonly string[] | undefined | null): boolean {
  return (tags ?? []).some((t) => t.replace(/^#/, '').toLowerCase() === PRIVATE_TAG);
}

// ---------------------------------------------------------------- settings

/** The policy for a workspace folder: its registry entry's exclude list (a
 * folder the app never registered has none). */
export function mcpPrivacyFor(workspacePath: string, homeDir?: string): McpPrivacy {
  const resolved = path.resolve(workspacePath);
  const entry = readRegistry(homeDir).workspaces.find((w) => path.resolve(w.path) === resolved);
  return { excludedProjects: new Set(entry?.mcpExcludedProjects ?? []) };
}

/** `GET /api/workspaces/active/mcp-privacy`. */
export function getActiveMcpPrivacy(homeDir?: string): { excludedProjects: string[] } {
  return { excludedProjects: getActiveWorkspaceOrThrow(homeDir).mcpExcludedProjects ?? [] };
}

/** `PUT /api/workspaces/active/mcp-privacy {excludedProjects}`. */
export function setActiveMcpPrivacy(excludedProjects: unknown, homeDir?: string): { excludedProjects: string[] } {
  if (!Array.isArray(excludedProjects) || excludedProjects.some((s) => typeof s !== 'string')) {
    throw new HttpError('excludedProjects must be an array of project slugs', 400);
  }
  const active = getActiveWorkspaceOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === active.id);
  if (!entry) throw new HttpError('no active workspace', 409);
  entry.mcpExcludedProjects = [...new Set(excludedProjects as string[])].sort();
  writeRegistry(registry, homeDir);
  return { excludedProjects: entry.mcpExcludedProjects };
}

// ---------------------------------------------------------------- predicates

export function projectHidden(p: McpPrivacy, slug: string): boolean {
  return p.excludedProjects.has(slug);
}

export function taskHidden(p: McpPrivacy, task: { projectSlug: string; tags: readonly string[] }): boolean {
  return projectHidden(p, task.projectSlug) || hasPrivateTag(task.tags);
}

function taskIdHidden(p: McpPrivacy, workspacePath: string, taskId: string): boolean {
  const task = queryTaskById(workspacePath, taskId);
  return task !== null && taskHidden(p, task);
}

/** Names a hidden item could be suggested under in a "did you mean" hint. */
export function hiddenNames(p: McpPrivacy, workspacePath: string): Set<string> {
  const names = new Set<string>(p.excludedProjects);
  for (const n of queryAllNotes(workspacePath)) if (hasPrivateTag(n.tags)) names.add(n.slug);
  for (const m of queryAllMemories(workspacePath)) if (hasPrivateTag(m.tags)) names.add(m.slug);
  return names;
}

/** Drops hidden names from an error's "did you mean: a, b?" hint. */
export function redactHint(message: string, hidden: Set<string>): string {
  return message.replace(/ — did you mean: ([^?]*)\?$/, (_all, list: string) => {
    const kept = list.split(', ').filter((name) => !hidden.has(name));
    return kept.length > 0 ? ` — did you mean: ${kept.join(', ')}?` : '';
  });
}

// ---------------------------------------------------------------- reads

export function filterTasks<T extends { projectSlug: string; tags: readonly string[] }>(p: McpPrivacy, tasks: T[]): T[] {
  return tasks.filter((t) => !taskHidden(p, t));
}

function projectView(p: McpPrivacy, project: ProjectSummary): ProjectSummary {
  return { ...project, tasks: project.tasks.filter((t: Task) => !hasPrivateTag(t.tags)) };
}

export function visibleProjects(p: McpPrivacy, workspacePath: string): ProjectSummary[] {
  return listProjects(workspacePath)
    .filter((proj) => !projectHidden(p, proj.slug))
    .map((proj) => projectView(p, proj));
}

export function visibleProject(p: McpPrivacy, workspacePath: string, slug: string): ProjectSummary {
  if (projectHidden(p, slug)) throw new PrivacyError(`no project with slug "${slug}"`);
  return projectView(p, getProject(workspacePath, slug));
}

export function visibleJournalEntry(p: McpPrivacy, workspacePath: string, date: string): JournalEntry {
  const entry = getJournalEntry(workspacePath, date.slice(0, 4), date);
  if (hasPrivateTag(entry.frontmatter.tags)) throw new PrivacyError(`no journal entry for ${date}`);
  const linkedTasks = entry.frontmatter.linkedTasks.filter((id) => !taskIdHidden(p, workspacePath, id));
  return { ...entry, frontmatter: { ...entry.frontmatter, linkedTasks } };
}

export function visibleNote(workspacePath: string, slug: string): Note {
  const note = getNote(workspacePath, slug);
  if (hasPrivateTag(note.frontmatter.tags)) throw new PrivacyError(`no note with slug "${slug}"`);
  return note;
}

export function filterNotes<T extends { tags: readonly string[] }>(notes: T[]): T[] {
  return notes.filter((n) => !hasPrivateTag(n.tags));
}

export function filterMemories<T extends { tags: readonly string[] }>(memories: T[]): T[] {
  return memories.filter((m) => !hasPrivateTag(m.tags));
}

/** Search results an agent may see. Memory hits only when recallable. */
export function filterSearchResults(p: McpPrivacy, results: SearchResult[], recallable: Set<string>): SearchResult[] {
  return results.filter((r) => {
    switch (r.type) {
      case 'task':
        return !taskHidden(p, r.task);
      case 'note':
        return !hasPrivateTag(r.note.tags);
      case 'journal':
        return !hasPrivateTag(r.tags);
      case 'project':
        return !projectHidden(p, r.project.slug);
      case 'memory':
        return !hasPrivateTag(r.memory.tags) && recallable.has(r.memory.slug);
      default:
        return false;
    }
  });
}

/** Backlinks an agent may see; the target itself must be visible. */
export function filterBacklinks(p: McpPrivacy, workspacePath: string, kind: string, id: string, refs: LinkRef[]): LinkRef[] {
  assertLinkTargetVisible(p, workspacePath, kind, id);
  return refs.filter((ref) => {
    if (ref.kind === 'task') return !taskIdHidden(p, workspacePath, ref.id);
    if (ref.kind === 'note') return !noteSlugPrivate(workspacePath, ref.id);
    if (ref.kind === 'journal') return !journalPrivate(workspacePath, ref.id);
    return true;
  });
}

function noteSlugPrivate(workspacePath: string, slug: string): boolean {
  const note = queryAllNotes(workspacePath).find((n) => n.slug === slug);
  return note !== undefined && hasPrivateTag(note.tags);
}

function journalPrivate(workspacePath: string, date: string): boolean {
  try {
    return hasPrivateTag(getJournalEntry(workspacePath, date.slice(0, 4), date).frontmatter.tags);
  } catch {
    return false;
  }
}

function assertLinkTargetVisible(p: McpPrivacy, workspacePath: string, kind: string, id: string): void {
  if (kind === 'task' && taskIdHidden(p, workspacePath, id)) throw new PrivacyError(`no task with id "${id}"`);
  if (kind === 'note' && noteSlugPrivate(workspacePath, id)) throw new PrivacyError(`no note with slug "${id}"`);
  if (kind === 'journal' && journalPrivate(workspacePath, id)) throw new PrivacyError(`no journal entry for ${id}`);
}

export function visibleMemoryList(items: MemoryListItem[]): MemoryListItem[] {
  return filterMemories(items);
}

// ---------------------------------------------------------------- write guards

export function assertProjectWritable(p: McpPrivacy, slug: string): void {
  if (projectHidden(p, slug)) throw new PrivacyError(`no project with slug "${slug}"`);
}

/** A task an agent may change: its project visible, the task not private. */
export function assertTaskWritable(p: McpPrivacy, workspacePath: string, projectSlug: string, taskId: string): void {
  assertProjectWritable(p, projectSlug);
  const task = getProject(workspacePath, projectSlug).tasks.find((t) => t.id === taskId);
  if (task && hasPrivateTag(task.tags)) throw new PrivacyError(`no task with id "${taskId}" in project "${projectSlug}"`);
}

export function assertTaskIdWritable(p: McpPrivacy, workspacePath: string, taskId: string): void {
  if (taskIdHidden(p, workspacePath, taskId)) throw new PrivacyError(`no task with id "${taskId}"`);
}

/** A journal day an agent may write: new, or existing and not private. */
export function assertJournalWritable(workspacePath: string, date: string): void {
  if (journalPrivate(workspacePath, date)) throw new PrivacyError(`journal entry ${date} is not available to agents`, 403);
}

export function assertNoteWritable(workspacePath: string, slug: string): void {
  visibleNote(workspacePath, slug);
}

export function assertMemoryVisible(tags: readonly string[], slug: string): void {
  if (hasPrivateTag(tags)) throw new PrivacyError(`no memory with slug "${slug}"`);
}

export type { IndexedTask };
