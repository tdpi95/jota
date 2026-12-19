// Cross-type full-text search service (PLAN.md "Search (cross-type
// full-text)", milestone 25) — the one implementation both routes/search.ts
// and mcp/tools.ts's `search_everything` call, per CLAUDE.md's "business
// logic lives in services/*.ts" convention. Doesn't belong inside any one of
// services/{tasks,notes,journal,projects}.ts since it crosses all four —
// same "aggregate queries get their own isolated module" precedent as
// lib/index/queries.ts itself (milestone 9).

import { queryFullTextSearch, type SearchContentType, type SearchResult } from '../lib/index/queries.js';
import { findMatchLines } from '../lib/searchLines.js';
import { getJournalEntry } from './journal.js';
import { getNote } from './notes.js';

export type { SearchContentType, SearchResult } from '../lib/index/queries.js';
export type { LineMatch } from '../lib/searchLines.js';

export interface SearchInput {
  query: string;
  from?: string;
  to?: string;
  types?: SearchContentType[];
}

/** The text a result's body-level matches are located in. Read from the
 * source file, not the index: the index's body has encrypted tokens removed,
 * which would shift every line number after one. A file that can't be read
 * or parsed just gets no line info — the result itself is still returned. */
function bodyOf(workspacePath: string, result: SearchResult): string | null {
  try {
    switch (result.type) {
      case 'note':
        return getNote(workspacePath, result.note.slug).body;
      case 'journal':
        return getJournalEntry(workspacePath, result.date.slice(0, 4), result.date).body;
      case 'project':
        return result.project.description;
      case 'memory':
        // The index copy (encrypted spans stripped); memories are short.
        return result.memory.body;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** `GET /api/search` and the `search_everything` MCP tool. Empty/whitespace-
 * only query returns no results rather than the whole vault, same
 * convention as `searchTasks`/`searchNotes`. Note, journal and project
 * results also carry `matches` — the 1-based body line(s) the query hit, with
 * an excerpt each — so a caller can jump straight to the spot. */
export function searchEverything(workspacePath: string, input: SearchInput): SearchResult[] {
  const query = input.query?.trim();
  if (!query) return [];
  const results = queryFullTextSearch(workspacePath, { query, from: input.from, to: input.to, types: input.types });
  for (const result of results) {
    if (result.type === 'task') continue;
    const body = bodyOf(workspacePath, result);
    if (body === null) continue;
    const { matches, total } = findMatchLines(body, query);
    if (matches.length === 0) continue;
    result.matches = matches;
    result.totalMatches = total;
  }
  return results;
}
