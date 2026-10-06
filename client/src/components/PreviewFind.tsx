import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { findRanges, MAX_MATCHES, scrollRangeIntoView, type PreviewFindQuery } from '../lib/previewFind';
import { ICON_PATHS } from '../lib/vscodeSearchPanel';

/** Imperative handle for `useFindShortcut`, the same shape as
 * `MarkdownEditorHandle.openFind` on the Edit side. */
export interface PreviewFindHandle {
  openFind: () => void;
}

const MATCH_HIGHLIGHT = 'preview-find-match';
const CURRENT_HIGHLIGHT = 'preview-find-current';

function Icon({ paths }: { paths: string }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={{ __html: paths }}
    />
  );
}

/** Index of the first match at or below the top of what's on screen, so a
 * new search starts where the user is reading rather than jumping back to
 * the top of a long entry. */
function firstVisibleMatch(ranges: Range[]): number {
  const i = ranges.findIndex((r) => r.getBoundingClientRect().bottom >= 0);
  return i < 0 ? 0 : i;
}

/**
 * Find (no replace) for a note's/journal entry's rendered Preview — the
 * read-only counterpart of Edit mode's `VscodeSearchPanel`, reusing its
 * `.find-*` look. Wraps the preview element; matches are drawn with the CSS
 * Custom Highlight API (`::highlight(...)` in app.css), so the preview's
 * HTML is never touched. Re-searches whenever the preview's content
 * changes underneath it (a decrypted region, an autosave from elsewhere).
 */
const PreviewFind = forwardRef<PreviewFindHandle, { children: ReactNode }>(function PreviewFind({ children }, ref) {
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState<PreviewFindQuery>({ search: '', caseSensitive: false, wholeWord: false, regexp: false });
  const [ranges, setRanges] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  const [contentVersion, setContentVersion] = useState(0);
  const lastQueryRef = useRef<PreviewFindQuery | null>(null);

  useImperativeHandle(ref, () => ({
    openFind() {
      setIsOpen(true);
      inputRef.current?.focus();
      inputRef.current?.select();
    },
  }));

  useEffect(() => {
    if (!isOpen) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [isOpen]);

  useEffect(() => {
    const content = contentRef.current;
    if (!isOpen || !content) return;
    const observer = new MutationObserver(() => setContentVersion((v) => v + 1));
    observer.observe(content, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [isOpen]);

  // Layout effect so the count and highlights land in the same frame as
  // the keystroke, not one paint behind it.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!isOpen || !content) {
      setRanges([]);
      setCurrent(-1);
      return;
    }
    const next = findRanges(content, query);
    setRanges(next);
    if (lastQueryRef.current !== query) {
      // A new query: start from what's on screen and bring it into view.
      lastQueryRef.current = query;
      const start = next.length ? firstVisibleMatch(next) : -1;
      setCurrent(start);
      if (start >= 0) scrollRangeIntoView(next[start]);
    } else {
      // Same query, content changed: keep the position, don't scroll.
      setCurrent((c) => (next.length ? Math.min(Math.max(c, 0), next.length - 1) : -1));
    }
  }, [isOpen, query, contentVersion]);

  useEffect(() => {
    if (typeof CSS === 'undefined' || !CSS.highlights || ranges.length === 0) return;
    CSS.highlights.set(MATCH_HIGHLIGHT, new Highlight(...ranges.filter((_, i) => i !== current)));
    if (current >= 0) CSS.highlights.set(CURRENT_HIGHLIGHT, new Highlight(ranges[current]));
    return () => {
      CSS.highlights.delete(MATCH_HIGHLIGHT);
      CSS.highlights.delete(CURRENT_HIGHLIGHT);
    };
  }, [ranges, current]);

  function go(step: 1 | -1) {
    if (ranges.length === 0) return;
    const next = (current + step + ranges.length) % ranges.length;
    setCurrent(next);
    scrollRangeIntoView(ranges[next]);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      setIsOpen(false);
    } else if (e.key === 'Enter' && e.target === inputRef.current) {
      e.preventDefault();
      go(e.shiftKey ? -1 : 1);
    }
  }

  const toggles: { key: 'caseSensitive' | 'wholeWord' | 'regexp'; label: string; title: string }[] = [
    { key: 'caseSensitive', label: 'Aa', title: 'Match Case' },
    { key: 'wholeWord', label: 'ab', title: 'Match Whole Word' },
    { key: 'regexp', label: '.*', title: 'Use Regular Expression' },
  ];
  const countText = !query.search
    ? ''
    : ranges.length === 0
      ? 'No results'
      : `${current + 1} of ${ranges.length}${ranges.length >= MAX_MATCHES ? '+' : ''}`;

  return (
    <div className="find-float-host">
      {isOpen && (
        <div className="find-float-anchor">
          <div className="find-panel find-float-panel" onKeyDown={onKeyDown}>
            <div className="find-row">
              <div className="find-input-wrap">
                <input
                  ref={inputRef}
                  className="find-input"
                  placeholder="Find"
                  aria-label="Find"
                  value={query.search}
                  onChange={(e) => setQuery({ ...query, search: e.target.value })}
                />
                <span className="find-count">{countText}</span>
              </div>
              <div className="find-toggle-group">
                {toggles.map(({ key, label, title }) => (
                  <button
                    key={key}
                    type="button"
                    className={`find-toggle-btn ${key === 'wholeWord' ? 'find-toggle-underline' : ''} ${query[key] ? 'is-active' : ''}`}
                    title={title}
                    aria-label={title}
                    aria-pressed={query[key]}
                    onClick={() => setQuery({ ...query, [key]: !query[key] })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="find-nav-group">
                <button type="button" className="find-icon-btn" title="Previous Match (Shift+Enter)" aria-label="Previous Match" onClick={() => go(-1)}>
                  <Icon paths={ICON_PATHS.chevronUp} />
                </button>
                <button type="button" className="find-icon-btn" title="Next Match (Enter)" aria-label="Next Match" onClick={() => go(1)}>
                  <Icon paths={ICON_PATHS.chevronDown} />
                </button>
              </div>
              <button type="button" className="find-icon-btn find-close" title="Close (Escape)" aria-label="Close" onClick={() => setIsOpen(false)}>
                <Icon paths={ICON_PATHS.close} />
              </button>
            </div>
          </div>
        </div>
      )}
      <div ref={contentRef}>{children}</div>
    </div>
  );
});

export default PreviewFind;
