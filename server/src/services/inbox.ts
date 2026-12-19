// The inbox (milestone 47, Phase 5.3 of the self-hosting proposal): quick
// captures waiting to be sorted. Not a new content type — ordinary tasks in
// the reserved project `projects/inbox.md` (services/projects.ts
// `INBOX_SLUG`), created on first capture. Sorting is `moveTask` plus the
// usual task edits; there is nothing inbox-specific to parse.

import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from '../lib/httpError.js';
import type { Task } from '../types.js';
import { INBOX_NAME, INBOX_SLUG, loadProjectFile } from './projects.js';
import { createTask } from './tasks.js';

export { INBOX_SLUG };

export interface Inbox {
  slug: typeof INBOX_SLUG;
  /** The project's own name (it can be renamed; the slug can't). */
  name: string;
  exists: boolean;
  /** Not-done tasks, oldest capture first. */
  tasks: Task[];
  count: number;
}

/** `GET /api/inbox`: what's waiting to be sorted. Read from the file, like
 * every single-project read. */
export function getInbox(workspacePath: string): Inbox {
  if (!fs.existsSync(path.join(workspacePath, 'projects', `${INBOX_SLUG}.md`))) {
    return { slug: INBOX_SLUG, name: INBOX_NAME, exists: false, tasks: [], count: 0 };
  }
  const parsed = loadProjectFile(workspacePath, INBOX_SLUG);
  const tasks = parsed.blocks.flatMap((b) => (b.type === 'task' && b.task.status !== 'done' ? [b.task] : []));
  return { slug: INBOX_SLUG, name: parsed.frontmatter.name || INBOX_NAME, exists: true, tasks, count: tasks.length };
}

/** Longest task line a capture keeps; the rest of a long message goes to
 * the description. */
const MAX_TITLE = 200;

/**
 * Splits a captured message into a task: the first non-empty line is the
 * text, the rest the description, and `extra` (attachment embeds) is added
 * below. A message with no text gets `fallbackTitle`.
 */
export function captureToTask(raw: string, extra: string[] = [], fallbackTitle = 'Capture'): { text: string; description: string | null } {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  let text = first === -1 ? '' : lines[first].trim();
  const rest = first === -1 ? [] : lines.slice(first + 1);
  if (text.length > MAX_TITLE) {
    const cut = text.lastIndexOf(' ', MAX_TITLE);
    const at = cut > MAX_TITLE / 2 ? cut : MAX_TITLE;
    rest.unshift(text.slice(at).trim());
    text = `${text.slice(0, at).trim()}…`;
  }
  const body = [rest.join('\n').trim(), ...extra].filter(Boolean).join('\n\n');
  return { text: text || fallbackTitle, description: body || null };
}

/** Puts one capture into the inbox (creating it if needed) as a task. */
export function captureToInbox(
  workspacePath: string,
  input: { text: string; description?: string | null },
  origin = 'api',
): Task {
  if (!input.text?.trim()) throw new HttpError('text is required', 400);
  return createTask(workspacePath, INBOX_SLUG, { text: input.text, description: input.description ?? null }, origin);
}
