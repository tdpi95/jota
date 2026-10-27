// Locates *where* in a body a full-text query matched, so a search result can
// say "line 12" and the UI can jump straight to it. The FTS5 index only knows
// which document matched (and a snippet excerpt) — never a line number — so
// this re-scans the document's own text at result time. Derived, like the
// index itself: nothing here is stored, and it reads only the markdown.

import { ENCRYPTED_TOKEN_RE } from './markdown/encrypted.js';

export interface LineMatch {
  /** 1-based line within the body (frontmatter excluded) — the same numbering
   * the editor shows for that body. */
  line: number;
  /** An excerpt of that line around its first hit, with `…` where it was cut. */
  text: string;
  /** `[start, end)` offsets into `text` of every query term hit, so a UI can
   * highlight them without parsing markers out of the text. */
  ranges: [number, number][];
}

export interface LineMatches {
  /** The first few matching lines, in document order. */
  matches: LineMatch[];
  /** How many lines matched in all (≥ `matches.length`). */
  total: number;
}

const MAX_MATCHES = 3;
const EXCERPT_RADIUS = 60;

/** Lower-cases and strips diacritics one code point at a time, returning the
 * folded text plus, for each folded UTF-16 unit, the offset of the original
 * unit it came from. Folding per code point (rather than normalizing the
 * whole string) keeps positions mappable back onto the original line, and
 * matches FTS5's default `unicode61` tokenizer, which also folds case and
 * diacritics ("cafe" finds "café"). */
function foldWithMap(text: string): { folded: string; origin: number[] } {
  let folded = '';
  const origin: number[] = [];
  let offset = 0;
  for (const ch of text) {
    const f = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let i = 0; i < f.length; i++) origin.push(offset);
    folded += f;
    offset += ch.length;
  }
  origin.push(offset);
  return { folded, origin };
}

/** Whitespace-separated query terms, folded — the same split the FTS query
 * (`toFtsMatchQuery`) uses. */
function queryTerms(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => foldWithMap(t).folded)
    .filter(Boolean);
}

function blankEncryptedTokens(body: string): string {
  // Same length, so offsets and line numbers still line up with the raw body.
  return body.replace(ENCRYPTED_TOKEN_RE, (m) => ' '.repeat(m.length));
}

function lineHits(line: string, terms: string[]): { start: number; end: number }[] {
  const { folded, origin } = foldWithMap(line);
  const hits: { start: number; end: number }[] = [];
  for (const term of terms) {
    let from = 0;
    for (;;) {
      const at = folded.indexOf(term, from);
      if (at < 0) break;
      hits.push({ start: origin[at], end: origin[at + term.length] });
      from = at + term.length;
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

function excerpt(line: string, hits: { start: number; end: number }[]): { text: string; ranges: [number, number][] } {
  const first = hits[0].start;
  let from = Math.max(0, first - EXCERPT_RADIUS);
  let to = Math.min(line.length, first + EXCERPT_RADIUS * 2);
  // Don't cut through a surrogate pair.
  if (from > 0 && /[\uDC00-\uDFFF]/.test(line[from])) from++;
  if (to < line.length && /[\uD800-\uDBFF]/.test(line[to - 1])) to--;
  const lead = from > 0 ? '…' : '';
  const trail = to < line.length ? '…' : '';
  const ranges: [number, number][] = [];
  for (const h of hits) {
    if (h.start < from || h.end > to) continue;
    const start = h.start - from + lead.length;
    const end = h.end - from + lead.length;
    const last = ranges[ranges.length - 1];
    if (last && start < last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return { text: `${lead}${line.slice(from, to)}${trail}`, ranges };
}

/**
 * The lines of `body` that match `query`. A line that contains *every* term
 * is preferred (the FTS query is an AND across the document, so that is the
 * line the user was most likely after); only if no line has them all does it
 * fall back to lines containing any term. Terms match as case/diacritic-
 * insensitive substrings — a superset of FTS5's prefix matching — so a hit
 * the index found is always locatable. Returns no matches when the query only
 * hit a title/tag/frontmatter field rather than the body text.
 */
export function findMatchLines(body: string, query: string): LineMatches {
  const terms = queryTerms(query);
  if (terms.length === 0) return { matches: [], total: 0 };

  const lines = blankEncryptedTokens(body).split('\n');
  const scored: { index: number; hits: { start: number; end: number }[]; all: boolean }[] = [];
  lines.forEach((line, index) => {
    const hits = lineHits(line, terms);
    if (hits.length === 0) return;
    const { folded } = foldWithMap(line);
    scored.push({ index, hits, all: terms.every((t) => folded.includes(t)) });
  });

  const preferred = scored.some((s) => s.all) ? scored.filter((s) => s.all) : scored;
  // Excerpts come from the blanked lines too, so ciphertext is never shown.
  const matches = preferred.slice(0, MAX_MATCHES).map(({ index, hits }) => {
    const { text, ranges } = excerpt(lines[index], hits);
    return { line: index + 1, text, ranges };
  });
  return { matches, total: preferred.length };
}
