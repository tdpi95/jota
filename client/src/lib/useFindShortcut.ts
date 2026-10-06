import { useEffect, type RefObject } from 'react';

import type { MarkdownEditorHandle } from '../components/MarkdownEditor';
import type { PreviewFindHandle } from '../components/PreviewFind';

/**
 * Makes Cmd/Ctrl+F reliably open find on a page with an Edit/Preview
 * toggle (`JournalDayPage`, `NoteBodyEditor`), whichever mode it's in. In
 * Edit it opens the `MarkdownEditor`'s own find/replace panel — relying on
 * that editor's `searchKeymap` binding alone only works while CodeMirror's
 * view has DOM focus (nothing catches the key if focus is on, say, the tag
 * input). In Preview it opens `PreviewFind`'s find bar over the rendered
 * text, staying in Preview. A page-scoped `window` keydown listener, same
 * as every other per-page shortcut in this app (`JournalDayPage`'s
 * prev/next-day nav isn't global either).
 */
export function useFindShortcut(
  viewMode: 'edit' | 'preview',
  editorRef: RefObject<MarkdownEditorHandle | null>,
  previewFindRef: RefObject<PreviewFindHandle | null>,
) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      if (viewMode === 'edit') editorRef.current?.openFind();
      else previewFindRef.current?.openFind();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, editorRef, previewFindRef]);
}
