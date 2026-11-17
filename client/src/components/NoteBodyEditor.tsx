import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { useRevealPreviewLine, useSearchTarget } from '../lib/searchTarget';
import { useFindShortcut } from '../lib/useFindShortcut';
import { useTabEditorState } from '../lib/tabs';
import { useViewModeShortcuts } from '../lib/useViewModeShortcuts';
import AttachmentField, { useAttachmentField } from './AttachmentField';
import { useBodyEncryption } from './BodyEncryption';
import MarkdownEditor, { type MarkdownEditorHandle } from './MarkdownEditor';
import PreviewFind, { type PreviewFindHandle } from './PreviewFind';
import ViewModeToggle from './ViewModeToggle';

/**
 * The note body's Edit ↔ rendered-preview toggle plus the editor/preview
 * itself — shared between `NoteDetailPage` (an existing note) and
 * `NewNotePage` (a not-yet-created draft), which otherwise differ in almost
 * everything else (fetching, autosave-vs-create-on-first-edit, delete,
 * history, filename). Owns its own `viewMode` state, seeded from the
 * app-wide `note-view-mode` preference (`GET/PUT /api/preferences/note-view-mode`,
 * same persistence shape as `CalendarPage`'s due/journal toggle) — so
 * switching notes, or reopening the app, comes back to whichever mode was
 * last used rather than always resetting to Edit. `forceEdit` opts out of
 * that seeding (a brand-new note always opens ready to type in); toggling
 * still saves the preference as usual.
 */
export default function NoteBodyEditor({
  body,
  onChange,
  disabled,
  forceEdit,
}: {
  body: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  forceEdit?: boolean;
}) {
  const { t } = useTranslation();
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const viewModeRef = useRef<'edit' | 'preview'>('edit');
  // This note's tab coming back (milestone 38): the mode, cursor and scroll it
  // was left with win over the app-wide mode preference below, which is also
  // left alone (a cursor only exists in Edit mode, so it isn't a mode choice).
  const tabEditorState = useTabEditorState(() => {
    if (viewModeRef.current === 'preview') return { mode: 'preview', anchor: { line: 1, col: 1 }, head: { line: 1, col: 1 }, scrollTop: 0, focused: false };
    const view = editorRef.current?.getViewState();
    return view ? { mode: 'edit', ...view } : null;
  });
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>(tabEditorState?.mode ?? 'edit');
  viewModeRef.current = viewMode;
  const attachmentState = useAttachmentField('notes', body, onChange);
  const previewFindRef = useRef<PreviewFindHandle>(null);
  useFindShortcut(viewMode, editorRef, previewFindRef);
  // Opened from a search result: jump to (and highlight) the matched line,
  // in whichever mode the note is in.
  const searchTarget = useSearchTarget();
  const previewRef = useRef<HTMLDivElement>(null);

  const { data: noteViewModeData } = useQuery({
    queryKey: ['noteViewModePreference'],
    queryFn: () => api.getNoteViewModePreference(),
    enabled: !forceEdit && !tabEditorState,
  });
  useEffect(() => {
    if (noteViewModeData && !forceEdit && !tabEditorState) setViewMode(noteViewModeData.noteViewMode);
  }, [noteViewModeData]);
  const setNoteViewModeMutation = useMutation({ mutationFn: (next: 'edit' | 'preview') => api.setNoteViewModePreference(next) });
  function changeViewMode(next: 'edit' | 'preview') {
    setViewMode(next);
    setNoteViewModeMutation.mutate(next);
  }
  useViewModeShortcuts(viewMode, changeViewMode);
  const encryption = useBodyEncryption({ body, onChange });
  useRevealPreviewLine(previewRef, searchTarget, encryption.previewHtml);

  return (
    <>
      <div className="body-toolbar">
        {encryption.toolbar}
        <ViewModeToggle
          mode={viewMode}
          onChange={changeViewMode}
          labels={{ edit: t('noteDetail.viewMode.edit'), preview: t('noteDetail.viewMode.preview') }}
        />
      </div>

      {viewMode === 'edit' ? (
        <>
          <MarkdownEditor
            ref={editorRef}
            className="journal-body"
            placeholder={t('noteDetail.bodyPlaceholder')}
            value={body}
            onChange={onChange}
            onPasteFiles={attachmentState.handleFiles}
            encryption={encryption.editorEncryption}
            disabled={disabled}
            revealTarget={searchTarget}
            initialViewState={tabEditorState}
          />
          <AttachmentField state={attachmentState} disabled={disabled} />
        </>
      ) : (
        <PreviewFind ref={previewFindRef}>
          {body.trim() ? (
            <div
              ref={previewRef}
              className="note-preview journal-body"
              onClick={encryption.handlePreviewClick}
              dangerouslySetInnerHTML={{ __html: encryption.previewHtml }}
            />
          ) : (
            <div className="note-preview journal-body note-preview-empty">{t('noteDetail.previewEmpty')}</div>
          )}
        </PreviewFind>
      )}
    </>
  );
}
