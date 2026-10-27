import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';

/** What a search result hands to the page it navigates to (router state):
 * the body line the query hit. */
export interface SearchTargetState {
  searchLine?: number;
}

/** A jump request: the line, plus the navigation it came from. `key` makes
 * two requests for the same line (clicking the same result twice, after
 * scrolling away) distinct, so the page re-reveals it. */
export interface SearchTarget {
  line: number;
  key: string;
}

/** The jump a search result asked this page to make, if it was opened from
 * one — a page already showing that note/day gets it too (the router doesn't
 * remount it), hence tracked per navigation rather than snapshotted at mount.
 * Stable across renders and in-page edits: only a new navigation changes it. */
export function useSearchTarget(): SearchTarget | null {
  const { state, key } = useLocation();
  const value = (state as SearchTargetState | null)?.searchLine;
  return useMemo(
    () => (typeof value === 'number' && value >= 1 ? { line: Math.floor(value), key } : null),
    [value, key],
  );
}

const PREVIEW_TARGET_CLASS = 'search-target-block';
const PREVIEW_TARGET_MS = 10_000;

/** The block at or just above `line` — the last `data-line` element (see
 * `renderMarkdown.ts`) starting on or before it, which is the deepest one
 * containing it, since nested blocks come later in document order. */
function blockForLine(root: HTMLElement, line: number): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (const el of root.querySelectorAll<HTMLElement>('[data-line]')) {
    if (Number(el.dataset.line) > line) break;
    found = el;
  }
  return found;
}

/**
 * Preview-mode version of the editor's jump-to-line: scrolls the rendered
 * block for `line` into the middle of the window and highlights it. The
 * preview's HTML is replaced as wikilinks/decryption resolve underneath it,
 * so the highlight is re-applied on every change of `html`, until the user
 * clicks or a few seconds pass. Scrolls only the first time.
 */
export function useRevealPreviewLine(ref: RefObject<HTMLElement | null>, target: SearchTarget | null, html: string): void {
  const doneRef = useRef(false);
  const scrolledRef = useRef(false);

  useEffect(() => {
    if (!target) return;
    doneRef.current = false;
    scrolledRef.current = false;
    const stop = () => {
      doneRef.current = true;
      ref.current?.querySelectorAll(`.${PREVIEW_TARGET_CLASS}`).forEach((el) => el.classList.remove(PREVIEW_TARGET_CLASS));
    };
    const timer = setTimeout(stop, PREVIEW_TARGET_MS);
    document.addEventListener('pointerdown', stop, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', stop, true);
    };
  }, [target, ref]);

  useEffect(() => {
    const root = ref.current;
    if (!root || !target || doneRef.current) return;
    const block = blockForLine(root, target.line);
    if (!block) return;
    block.classList.add(PREVIEW_TARGET_CLASS);
    if (!scrolledRef.current) {
      scrolledRef.current = true;
      block.scrollIntoView({ block: 'center' });
    }
  }, [html, target, ref]);
}
