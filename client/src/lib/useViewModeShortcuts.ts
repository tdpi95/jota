import { useEffect, useRef } from 'react';

import { shortcutLabel } from './shortcuts';

/** Tooltip suffix for the toggle button, e.g. "Preview (Ctrl+P)". */
export const VIEW_MODE_SHORTCUT_LABEL = shortcutLabel('P');

/**
 * Cmd/Ctrl+P toggles a page's body between Edit and Preview
 * (`JournalDayPage`, `NoteBodyEditor`). Cmd/Ctrl+E is left to the editor's
 * code-span shortcut. Page-scoped `window` listener, same
 * pattern as `useFindShortcut` — it must fire whether or not the editor has
 * focus, and in Preview there's no editor mounted to bind to at all.
 * `onChange` is whatever the toggle buttons themselves call, so a shortcut
 * behaves exactly like a click (e.g. notes persist the mode preference).
 */
export function useViewModeShortcuts(mode: 'edit' | 'preview', onChange: (next: 'edit' | 'preview') => void) {
  // Refs so the listener isn't re-attached every render just because the
  // caller passes a fresh inline function or the mode changed.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== 'p') return;
      // Ctrl+P would otherwise open the print dialog.
      e.preventDefault();
      onChangeRef.current(modeRef.current === 'edit' ? 'preview' : 'edit');
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
