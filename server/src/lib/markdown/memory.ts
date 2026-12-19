// Memory file parser/serializer (milestone 44, PLAN.md "Storage format" →
// "Memory file"). Lenient like note.ts: a hand edit that leaves a wrong
// shape is coerced, not rejected, and existing keys keep their order so an
// unchanged file round-trips byte-for-byte.

import { MEMORY_TYPES, type MemoryFrontmatter, type MemoryType } from '../../types.js';
import { parseFrontmatter, serializeFrontmatter, stringArray } from './frontmatter.js';

export interface ParsedMemoryFile {
  frontmatter: MemoryFrontmatter;
  /** Optional longer context, plain markdown. */
  body: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isMemoryType(value: unknown): value is MemoryType {
  return typeof value === 'string' && (MEMORY_TYPES as readonly string[]).includes(value);
}

function optionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

export function parseMemoryFile(fileContent: string): ParsedMemoryFile {
  const { data, body } = parseFrontmatter<Partial<Record<keyof MemoryFrontmatter, unknown>>>(fileContent);
  const validUntil = optionalString(data.validUntil);
  const { proposal, ...rest } = data;
  const frontmatter: MemoryFrontmatter = {
    ...rest,
    type: isMemoryType(data.type) ? data.type : 'fact',
    description: typeof data.description === 'string' ? data.description : String(data.description ?? ''),
    created: typeof data.created === 'string' ? data.created : String(data.created ?? ''),
    updated: typeof data.updated === 'string' ? data.updated : String(data.updated ?? ''),
    source: typeof data.source === 'string' && data.source.trim() !== '' ? data.source : 'user',
    tags: stringArray(data.tags),
    supersedes: optionalString(data.supersedes),
    validUntil: validUntil && DATE_RE.test(validUntil) ? validUntil : null,
    status: data.status === 'pending' ? 'pending' : 'active',
  };
  // Kept in its original key position when present, so the file round-trips.
  if (proposal === 'forget') {
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(data)) ordered[key] = key === 'proposal' ? 'forget' : frontmatter[key as keyof MemoryFrontmatter];
    for (const key of Object.keys(frontmatter)) if (!(key in ordered)) ordered[key] = frontmatter[key as keyof MemoryFrontmatter];
    return { frontmatter: ordered as unknown as MemoryFrontmatter, body };
  }
  return { frontmatter, body };
}

export function serializeMemoryFile(parsed: ParsedMemoryFile): string {
  return serializeFrontmatter(parsed.frontmatter, parsed.body);
}
