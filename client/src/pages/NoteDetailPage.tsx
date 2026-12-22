import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';

import * as api from '../api/client';
import Backlinks from '../components/Backlinks';
import { ConflictBanner } from '../components/ConflictDialog';
import HistoryPanel from '../components/HistoryPanel';
import NoteBodyEditor from '../components/NoteBodyEditor';
import { VIEW_MODE_ICONS } from '../components/ViewModeToggle';
import RawFileRepair, { isUnparsableFileError } from '../components/RawFileRepair';
import TagInput from '../components/TagInput';
import { formatTimestamp } from '../lib/date';
import { useAutosave } from '../lib/useAutosave';
import type { Note } from '../types';

const editable = (note: Note) => ({ title: note.frontmatter.title, tags: note.frontmatter.tags, body: note.body });
const EMPTY = { title: '', tags: [] as string[], body: '' };

export default function NoteDetailPage() {
  const { slug } = useParams();
  if (!slug) return null;
  // Remounts the whole subtree (resetting local state/timers) on navigation
  // between notes — same reasoning as JournalDayPageInner's `key={date}`.
  return <NoteDetailPageInner key={slug} slug={slug} />;
}

function NoteDetailPageInner({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Set by NewNotePage's hand-off right after creating the note — see
  // NoteBodyEditor's `forceEdit`.
  const forceEdit = Boolean((useLocation().state as { forceEdit?: boolean } | null)?.forceEdit);
  const queryClient = useQueryClient();

  const noteQuery = useQuery({ queryKey: ['note', slug], queryFn: () => api.getNote(slug) });
  const loaded = useMemo(() => noteQuery.data && editable(noteQuery.data.note), [noteQuery.data]);
  const autosave = useAutosave({
    path: `/notes/${slug}`,
    label: loaded?.title ?? slug,
    empty: EMPTY,
    loaded,
    // A blank title is never saved; the last one stands.
    prepare: (values, base) => (values.title.trim() ? values : { ...values, title: base.title }),
    save: async (values, base) => {
      const result = await api.updateNote(slug, { ...values, base });
      queryClient.setQueryData(['note', slug], result);
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      return editable(result.note);
    },
  });
  const { title, tags, body } = autosave.values;
  // Filename/slug editing — a separate, explicit action from the
  // continuous title/tags/body autosave above: unlike those, a rename
  // moves the actual file on disk, so it commits only when the user
  // finishes editing (Enter/blur), not per keystroke, and surfaces its own
  // error (e.g. a filename collision) rather than folding into `saveState`.
  const [editingSlug, setEditingSlug] = useState(false);
  const [slugDraft, setSlugDraft] = useState(slug);
  const [slugError, setSlugError] = useState<string | null>(null);

  const renameMutation = useMutation({
    mutationFn: (input: api.UpdateNoteInput) => api.updateNote(slug, input),
    onSuccess: ({ note }) => {
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      // NoteDetailPageInner is remounted (key={slug}) by this navigation,
      // which resets all of this component's local state — no manual
      // cleanup of editingSlug/slugDraft/slugError needed.
      navigate(`/notes/${note.slug}`, { replace: true });
    },
    onError: (err) => {
      setSlugError(err instanceof api.ApiError ? err.message : t('noteDetail.renameFailed'));
      setEditingSlug(true); // reopen so the user can see the error and adjust
    },
  });

  async function commitSlugEdit() {
    const nextSlug = slugDraft.trim();
    setEditingSlug(false);
    if (!nextSlug || nextSlug === slug) {
      setSlugDraft(slug);
      setSlugError(null);
      return;
    }
    setSlugError(null);
    // Pending text first: it can't be saved under the old name afterwards.
    if (!(await autosave.flush())) {
      setSlugError(t('noteDetail.renameUnsaved'));
      return;
    }
    renameMutation.mutate({ newSlug: nextSlug });
  }

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteNote(slug),
    onSuccess: () => {
      autosave.discard();
      queryClient.invalidateQueries({ queryKey: ['notes'] });
      navigate('/notes');
    },
  });

  function invalidateNote() {
    // A revert changes the file out from under local state without handing
    // back the new shape — refetch rather than setQueryData (HistoryPanel's
    // own convention).
    // A pending edit would otherwise hide the reverted text, then overwrite it.
    autosave.discard();
    queryClient.invalidateQueries({ queryKey: ['note', slug] });
    queryClient.invalidateQueries({ queryKey: ['notes'] });
  }

  if (noteQuery.isLoading) return <p className="page-sub">{t('noteDetail.loading')}</p>;
  if (noteQuery.isError) {
    if (!isUnparsableFileError(noteQuery.error)) return <p className="field-error">{(noteQuery.error as Error).message}</p>;
    // The file exists but its frontmatter can't be parsed — show the raw
    // markdown to fix in place (plus History, whose undo may be the fix).
    return (
      <div>
        <Link to="/notes" className="back-link">
          {t('noteDetail.allNotes')}
        </Link>
        <h1 className="raw-repair-title">{`notes/${slug}.md`}</h1>
        <RawFileRepair
          error={noteQuery.error.message}
          queryKey={['note', slug]}
          loadRaw={() => api.getNoteRaw(slug)}
          saveRaw={(content) => api.putNoteRaw(slug, content)}
          onFixed={invalidateNote}
        />
        <HistoryPanel path={`notes/${slug}.md`} onReverted={invalidateNote} />
      </div>
    );
  }

  const { frontmatter } = noteQuery.data!.note;

  return (
    <div>
      <Link to="/notes" className="back-link">
        {t('noteDetail.allNotes')}
      </Link>

      <ConflictBanner fields={autosave.conflict} onResolve={autosave.resolve} />

      <div className="note-detail-head">
        <input
          className="note-title-input"
          value={title}
          onChange={(e) => autosave.change({ title: e.target.value })}
          placeholder={t('noteDetail.titlePlaceholder')}
        />
        <button
          type="button"
          className="icon-btn"
          title={t('noteDetail.delete')}
          onClick={() => window.confirm(t('noteDetail.confirmDelete', { title: frontmatter.title })) && deleteMutation.mutate()}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="3 6 5 6 21 6" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
        </button>
      </div>
      <div className="page-sub">{t('noteDetail.timestamps', { created: formatTimestamp(frontmatter.created), updated: formatTimestamp(frontmatter.updated) })}</div>

      <div className="note-slug-row">
        {editingSlug ? (
          <input
            className="note-slug-input"
            value={slugDraft}
            onChange={(e) => setSlugDraft(e.target.value)}
            onBlur={commitSlugEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                setEditingSlug(false);
                setSlugDraft(slug);
                setSlugError(null);
              }
            }}
            disabled={renameMutation.isPending}
            autoFocus
          />
        ) : (
          <button
            type="button"
            className="note-slug-btn"
            title={t('noteDetail.renameFile')}
            onClick={() => {
              setSlugDraft(slug);
              setSlugError(null);
              setEditingSlug(true);
            }}
          >
            {VIEW_MODE_ICONS.edit}
            <span className="note-slug-text">notes/{slug}.md</span>
          </button>
        )}
        {slugError && <span className="field-error">{slugError}</span>}
      </div>

      <div className="journal-tags">
        <TagInput value={tags} onChange={(next) => autosave.change({ tags: next })} placeholder={t('noteDetail.tagPlaceholder')} />
      </div>

      <NoteBodyEditor body={body} onChange={(next) => autosave.change({ body: next })} disabled={noteQuery.isLoading} forceEdit={forceEdit} />
      <div className="journal-save-status">
        {autosave.state === 'unsaved' && t('noteDetail.unsaved')}
        {autosave.state === 'saving' && t('noteDetail.saving')}
        {autosave.state === 'saved' && t('noteDetail.saved')}
      </div>

      <Backlinks kind="note" id={slug} />
      <HistoryPanel path={`notes/${slug}.md`} onReverted={invalidateNote} />
    </div>
  );
}
