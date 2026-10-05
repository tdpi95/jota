// Dashboard greetings + quotes (milestone 36, PLAN.md "Greetings and
// quotes"). The quote lists are the user's own JSONL datasets, bundled
// verbatim under `src/data/quotes/` and imported `?raw` on demand, so each
// language's list is its own lazily-loaded chunk rather than part of the
// main bundle.

export interface Quote {
  quote: string;
  author: string;
}

/** Quotes longer than this are left out of the pool — the datasets include
 * multi-paragraph passages (up to ~4,000 characters) that don't fit a
 * one-line Dashboard slot. Keeps roughly 90% of each list. */
export const MAX_QUOTE_LENGTH = 300;

export type QuoteLanguage = 'en' | 'vi';

const loaders: Record<QuoteLanguage, () => Promise<{ default: string }>> = {
  en: () => import('../data/quotes/quotes-en.jsonl?raw'),
  vi: () => import('../data/quotes/quotes-vi.jsonl?raw'),
};

const cache = new Map<QuoteLanguage, Promise<Quote[]>>();

function parseJsonl(raw: string): Quote[] {
  const out: Quote[] = [];
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const obj = JSON.parse(line) as Partial<Quote>;
      if (typeof obj.quote !== 'string' || obj.quote.trim() === '') continue;
      if (obj.quote.length > MAX_QUOTE_LENGTH) continue;
      out.push({ quote: obj.quote.trim(), author: typeof obj.author === 'string' ? obj.author.trim() : '' });
    } catch {
      // A malformed line is skipped rather than failing the whole list.
    }
  }
  return out;
}

export function loadQuotes(language: QuoteLanguage): Promise<Quote[]> {
  let pending = cache.get(language);
  if (!pending) {
    pending = loaders[language]().then((m) => parseJsonl(m.default));
    pending.catch(() => cache.delete(language));
    cache.set(language, pending);
  }
  return pending;
}

/** The day's default quote: a stable hash of the date (FNV-1a), so every
 * launch on the same day lands on the same quote until the user refreshes. */
export function dailyQuoteIndex(date: string, count: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < date.length; i++) {
    h ^= date.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % count;
}

/** A random index other than `current` (when there's more than one). */
export function randomQuoteIndex(count: number, current: number): number {
  if (count <= 1) return 0;
  const next = Math.floor(Math.random() * (count - 1));
  return next >= current ? next + 1 : next;
}

/** The markdown written by "Save to journal": a blockquote with the author
 * on its own attribution line. Also what the Dashboard looks for in today's
 * body to show the quote as already saved. */
export function quoteMarkdown(q: Quote): string {
  const lines = q.quote.split('\n').map((l) => `> ${l}`.trimEnd());
  if (q.author) lines.push('>', `> — ${q.author}`);
  return lines.join('\n');
}

export type GreetingSlot = 'morning' | 'afternoon' | 'evening' | 'night';

export function greetingSlot(hour: number): GreetingSlot {
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 22) return 'evening';
  return 'night';
}
