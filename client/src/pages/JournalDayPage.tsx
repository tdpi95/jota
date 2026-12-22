import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { registerPendingSave } from '../lib/workspaceScope';
import * as api from '../api/client';
import AttachmentField, { useAttachmentField } from '../components/AttachmentField';
import { useBodyEncryption } from '../components/BodyEncryption';
import Backlinks from '../components/Backlinks';
import HistoryPanel from '../components/HistoryPanel';
import RawFileRepair, { isUnparsableFileError } from '../components/RawFileRepair';
import MarkdownEditor, { type MarkdownEditorHandle } from '../components/MarkdownEditor';
import { useRevealPreviewLine, useSearchTarget } from '../lib/searchTarget';
import PreviewFind, { type PreviewFindHandle } from '../components/PreviewFind';
import ViewModeToggle from '../components/ViewModeToggle';
import TagInput from '../components/TagInput';
import { addDays, formatDateLong, todayStr, yearOf } from '../lib/date';
import { useFindShortcut } from '../lib/useFindShortcut';
import { useOpenInNewTab, useTabEditorState } from '../lib/tabs';
import { useViewModeShortcuts } from '../lib/useViewModeShortcuts';
import type { IndexedTask, TaskStatus } from '../types';
import { StatusIcon } from '../components/TaskStatusButton';

// Every autosave is also a git commit (PLAN.md: every write is committed,
// that's the undo mechanism) — a short delay fires on almost every normal
// mid-sentence thinking pause while journaling, producing a commit per
// pause. User-configurable via Settings (`autosaveIntervalPreference`
// below), defaulting to 30s server-side; this is only the value shown
// before that preference has loaded, so it must match that default exactly
// or the debounce would visibly jump once the real value arrives. The
// unmount-flush effect below still saves immediately on navigate-away
// regardless of this delay, so nothing is lost by waiting longer here.
const DEFAULT_AUTOSAVE_DELAY_MS = 30_000;
const SEARCH_DEBOUNCE_MS = 300;

interface LinkedTaskInfo {
  id: string;
  title: string;
  projectColor: string;
  projectSlug: string;
  projectName: string;
  status: TaskStatus;
}

export default function JournalDayPage() {
  const { date: dateParam } = useParams();
  const date = dateParam ?? todayStr();
  // Remounts the whole subtree (and so resets all local state below) every
  // time the date changes — simpler and less error-prone than reconciling
  // in-flight edits/autosave timers across a param change by hand.
  return <JournalDayPageInner key={date} date={date} />;
}

function JournalDayPageInner({ date }: { date: string }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'vi' ? 'vi' : 'en';
  const year = yearOf(date);
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const openInNewTab = useOpenInNewTab();
  // Set by the global "quick add journal" keyboard shortcut
  // (`KeyboardShortcuts`), which navigates here expecting to land the user
  // straight in the editor. Read once at mount (this component fully
  // remounts per `date` via the `key={date}` in JournalDayPage above), not
  // tracked in state — there's nothing to react to afterward.
  const focusEditorOnMount = Boolean((location.state as { focusEditor?: boolean } | null)?.focusEditor);

  const entryQuery = useQuery({ queryKey: ['journalEntry', date], queryFn: () => api.getJournalEntry(year, date) });
  // Settings-configurable (`SettingsPage`'s Autosave section) — read fresh
  // on every mount rather than bootstrapped app-wide like theme/language,
  // since this only affects a debounce timer, not anything rendered before
  // this page exists. Kept in a ref (not state) purely so `scheduleSave`
  // below always reads the latest value without needing to be redefined
  // (and its pending `setTimeout` rescheduled) every time the query resolves.
  const autosaveIntervalQuery = useQuery({ queryKey: ['autosaveIntervalPreference'], queryFn: api.getAutosaveIntervalPreference });
  const autosaveDelayMsRef = useRef(DEFAULT_AUTOSAVE_DELAY_MS);
  autosaveDelayMsRef.current = autosaveIntervalQuery.data ? autosaveIntervalQuery.data.autosaveIntervalSeconds * 1000 : DEFAULT_AUTOSAVE_DELAY_MS;
  // All projects (with their tasks embedded) — read directly from the
  // project files, not the index, so linked-task chip titles/colors are
  // never stale (PLAN.md "which reads go where"). There's no standalone
  // "get task by id" endpoint, so this doubles as that lookup.
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });

  const [body, setBody] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  // Today opens ready to write in; any other day opens read-only-looking
  // (Preview) since it's someone looking back rather than composing — each
  // mount (a fresh `key={date}` in JournalDayPage above) re-derives this
  // from that day's own date, so navigating via prev/next day always lands
  // on the right default rather than carrying over whatever mode was last
  // active.
  // A tab coming back (milestone 38) keeps the mode/cursor/scroll it was left
  // with instead.
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const viewModeRef = useRef<'edit' | 'preview'>('edit');
  const tabEditorState = useTabEditorState(() => {
    if (viewModeRef.current === 'preview') return { mode: 'preview', anchor: { line: 1, col: 1 }, head: { line: 1, col: 1 }, scrollTop: 0, focused: false };
    const view = editorRef.current?.getViewState();
    return view ? { mode: 'edit', ...view } : null;
  });
  const [viewMode, setViewMode] = useState<'edit' | 'preview'>(() => tabEditorState?.mode ?? (date === todayStr() ? 'edit' : 'preview'));
  viewModeRef.current = viewMode;
  const previewFindRef = useRef<PreviewFindHandle>(null);
  useFindShortcut(viewMode, editorRef, previewFindRef);
  // Opened from a search result: jump to (and highlight) the matched line.
  const searchTarget = useSearchTarget();
  const previewRef = useRef<HTMLDivElement>(null);
  useViewModeShortcuts(viewMode, setViewMode);
  // 'unsaved' (waiting out the debounce) is distinct from 'saving' (the PUT
  // is actually in flight) — the debounce timer resets on every keystroke,
  // so while actively composing with pauses shorter than the configured
  // interval it never fires at all; labeling that whole stretch "Saving…"
  // read as permanently stuck once the interval grew past a couple of
  // seconds, even though nothing had actually started saving yet.
  const [saveState, setSaveState] = useState<'idle' | 'unsaved' | 'saving' | 'saved'>('idle');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  // `dirty` tracks "the user has typed/tagged something not yet persisted" —
  // set explicitly by the edit handlers below (handleBodyChange/handleTagsChange),
  // never inferred by diffing body/tags against the loaded entry. That
  // diffing approach was tried first and had a real race: the effect that
  // syncs freshly-loaded data into local state, and the debounce-scheduling
  // effect, both react to the *same* [body, tags] change, and on the render
  // where loaded data first lands there's a window where one has updated and
  // the other hasn't — enough for a spurious "unsaved change" to be detected
  // and an empty/stale value flushed to disk. Driving `dirty` only from the
  // actual onChange handlers removes the ambiguity entirely.
  const dirtyRef = useRef(false);
  const latestRef = useRef({ body: '', tags: [] as string[] });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  latestRef.current = { body, tags };

  // Skipped while `dirty`: link/unlink (and a save landing mid-typing) push
  // the server's copy of the entry into the cache, and that copy doesn't
  // have the not-yet-autosaved edits — syncing it in would silently wipe
  // them. The pending save still carries them and the PUT leaves
  // linkedTasks untouched, so they reach disk intact.
  useEffect(() => {
    if (entryQuery.data && !dirtyRef.current) {
      setBody(entryQuery.data.entry.body);
      setTags(entryQuery.data.entry.frontmatter.tags);
    }
  }, [entryQuery.data]);

  const saveMutation = useMutation({
    mutationFn: (input: api.PutJournalInput) => api.putJournalEntry(year, date, input),
    onSuccess: (result) => {
      setSaveState('saved');
      queryClient.setQueryData(['journalEntry', date], result);
      queryClient.invalidateQueries({ queryKey: ['journalYear', year] });
      // A body going empty<->non-empty flips the calendar sidebar's
      // journal-entry dot for this day.
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
    // Still unsaved, so a reload of the data can't replace it, and signing
    // in again (or the next edit) saves it.
    onError: () => {
      dirtyRef.current = true;
      setSaveState('unsaved');
    },
  });

  function scheduleSave(nextBody: string, nextTags: string[]) {
    dirtyRef.current = true;
    setSaveState('unsaved');
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      dirtyRef.current = false;
      setSaveState('saving');
      saveMutation.mutate({ body: nextBody, tags: nextTags });
    }, autosaveDelayMsRef.current);
  }

  function handleBodyChange(next: string) {
    setBody(next);
    scheduleSave(next, tags);
  }

  function handleTagsChange(next: string[]) {
    setTags(next);
    scheduleSave(body, next);
  }

  // Flush any not-yet-debounced edit when navigating away (prev/next day,
  // another page) — without this, an edit made just before leaving is
  // silently dropped when the pending debounce timer above gets cleared by
  // unmount before it ever fires. Fire-and-forget: the request itself
  // outlives the component (it's a plain fetch, not tied to React), and
  // there's nothing left mounted to show a result against.
  useEffect(() => {
    const flush = async () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      const latest = latestRef.current;
      await api.putJournalEntry(year, date, { body: latest.body, tags: latest.tags }).catch((err) => {
        console.error('failed to flush journal autosave on navigation:', err);
        dirtyRef.current = true;
      });
      setSaveState(dirtyRef.current ? 'unsaved' : 'saved');
    };
    const unregister = registerPendingSave(flush);
    return () => {
      unregister();
      void flush();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(pickerQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [pickerQuery]);

  const searchQuery = useQuery({
    queryKey: ['taskSearch', debouncedQuery],
    queryFn: () => api.searchTasks(debouncedQuery),
    enabled: pickerOpen && debouncedQuery.trim().length > 0,
  });

  const linkMutation = useMutation({
    mutationFn: (taskId: string) => api.linkTaskToJournal(year, date, taskId),
    onSuccess: (result) => {
      queryClient.setQueryData(['journalEntry', date], result);
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
      setPickerOpen(false);
      setPickerQuery('');
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: (taskId: string) => api.unlinkTaskFromJournal(year, date, taskId),
    onSuccess: (result) => {
      queryClient.setQueryData(['journalEntry', date], result);
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
  });

  function invalidateEntry() {
    // Unlike saveMutation/linkMutation/unlinkMutation above, a revert
    // changes the file out from under us without handing back the new
    // entry shape — refetch rather than `setQueryData`. A revert is an
    // explicit "take the file's version", so drop any pending edit first —
    // otherwise the sync effect would skip the reverted content as dirty
    // and the debounced save would then overwrite the revert.
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    dirtyRef.current = false;
    setSaveState('idle');
    queryClient.invalidateQueries({ queryKey: ['journalEntry', date] });
    queryClient.invalidateQueries({ queryKey: ['journalYear', year] });
    queryClient.invalidateQueries({ queryKey: ['calendar'] });
  }

  const linkedTaskIds = entryQuery.data?.entry.frontmatter.linkedTasks ?? [];

  const tasksById = useMemo(() => {
    const map = new Map<string, LinkedTaskInfo>();
    for (const project of projectsQuery.data?.projects ?? []) {
      for (const task of project.tasks) {
        map.set(task.id, {
          id: task.id,
          title: task.text,
          projectColor: project.frontmatter.color,
          projectSlug: project.slug,
          projectName: project.frontmatter.name,
          status: task.status,
        });
      }
    }
    return map;
  }, [projectsQuery.data]);

  // Title-only view of tasksById for HistoryPanel's commit-message display.
  const taskTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const [id, info] of tasksById) map.set(id, info.title);
    return map;
  }, [tasksById]);

  const searchResults: IndexedTask[] = (searchQuery.data?.tasks ?? []).filter((task) => !linkedTaskIds.includes(task.id));

  const attachmentState = useAttachmentField('journal', body, handleBodyChange);
  const encryption = useBodyEncryption({ body, onChange: handleBodyChange });
  useRevealPreviewLine(previewRef, searchTarget, encryption.previewHtml);

  return (
    <div>
      <div className="journal-head">
        <button className="journal-nav-btn" onClick={() => navigate(`/journal/${yearOf(addDays(date, -1))}/${addDays(date, -1)}`)} title={t('journalDay.previousDay')}>
          ‹
        </button>
        <h1 className="journal-date">{formatDateLong(date, language)}</h1>
        <button className="journal-nav-btn" onClick={() => navigate(`/journal/${yearOf(addDays(date, 1))}/${addDays(date, 1)}`)} title={t('journalDay.nextDay')}>
          ›
        </button>
        {date !== todayStr() && (
          <button className="journal-today-btn" onClick={() => navigate(`/journal/${yearOf(todayStr())}/${todayStr()}`)} title={t('journalDay.jumpToToday')}>
            {t('journalDay.today')}
          </button>
        )}
      </div>
      <div className="page-sub">{date === todayStr() ? t('journalDay.today') : ''}</div>

      {entryQuery.isError ? (
        // A file that can't be read. Broken frontmatter (a 422) gets the raw
        // markdown to fix in place; anything else just the message. Either
        // way no normal editor, so nothing can autosave over the file — and
        // the History panel below still offers an undo.
        isUnparsableFileError(entryQuery.error) ? (
          <RawFileRepair
            error={entryQuery.error.message}
            queryKey={['journalEntry', date]}
            loadRaw={() => api.getJournalRaw(year, date)}
            saveRaw={(content) => api.putJournalRaw(year, date, content)}
            onFixed={invalidateEntry}
          />
        ) : (
          <p className="field-error journal-load-error">
            {entryQuery.error instanceof api.ApiError ? entryQuery.error.message : t('journalDay.failedToLoad')}
          </p>
        )
      ) : (
        <>
          <div className="journal-tags">
            <TagInput value={tags} onChange={handleTagsChange} placeholder={t('journalDay.tagPlaceholder')} />
          </div>

          <div className="body-toolbar">
            {encryption.toolbar}
            <ViewModeToggle
              mode={viewMode}
              onChange={setViewMode}
              labels={{ edit: t('journalDay.viewMode.edit'), preview: t('journalDay.viewMode.preview') }}
            />
          </div>

          {viewMode === 'edit' ? (
            <>
              <MarkdownEditor
                ref={editorRef}
                className="journal-body"
                placeholder={t('journalDay.bodyPlaceholder')}
                value={body}
                onChange={handleBodyChange}
                onPasteFiles={attachmentState.handleFiles}
                encryption={encryption.editorEncryption}
                disabled={entryQuery.isLoading}
                autoFocus={focusEditorOnMount}
                revealTarget={searchTarget}
                initialViewState={tabEditorState}
              />
              <AttachmentField state={attachmentState} disabled={entryQuery.isLoading} />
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
            <div className="note-preview journal-body note-preview-empty">{t('journalDay.previewEmpty')}</div>
          )}
        </PreviewFind>
      )}
      <div className="journal-save-status">
        {saveState === 'unsaved' && t('journalDay.unsaved')}
        {saveState === 'saving' && t('journalDay.saving')}
        {saveState === 'saved' && t('journalDay.saved')}
      </div>

      <div className="linked-section">
        <div className="linked-title">{t('journalDay.linkedTasks')}</div>
        {linkedTaskIds.length > 0 && (
          <ul className="linked-list">
            {linkedTaskIds.map((taskId) => {
              const info = tasksById.get(taskId);
              return (
                <li className={`linked-row ${info?.status === 'done' ? 'done' : ''}`} key={taskId}>
                  {info ? (
                    <span className={`status-btn st-${info.status} static`} title={t(`taskRow.status.${info.status}`)}>
                      <StatusIcon status={info.status} />
                    </span>
                  ) : (
                    <span className="status-btn static" />
                  )}
                  {info ? (
                    <button
                      type="button"
                      className="linked-row-title"
                      onClick={(e) => {
                        const to = `/projects/${info.projectSlug}`;
                        const state = { highlightTaskId: taskId };
                        if (!openInNewTab(e, to, state)) navigate(to, { state });
                      }}
                      onAuxClick={(e) => openInNewTab(e, `/projects/${info.projectSlug}`, { highlightTaskId: taskId })}
                    >
                      {info.title}
                    </button>
                  ) : (
                    <span className="linked-row-title missing">{taskId}</span>
                  )}
                  {info && (
                    <span className="linked-row-project">
                      <span className="project-dot" style={{ background: info.projectColor }} />
                      {info.projectName}
                    </span>
                  )}
                  <button className="linked-remove" onClick={() => unlinkMutation.mutate(taskId)} aria-label={t('journalDay.removeLink')}>
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="linked-wrap">
          <div className="picker-wrap">
            <button className="add-link-btn" onClick={() => setPickerOpen((v) => !v)}>
              {t('journalDay.addTask')}
            </button>
            {pickerOpen && (
              <div className="picker-panel">
                <input
                  className="picker-input"
                  placeholder={t('journalDay.searchPlaceholder')}
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  autoFocus
                />
                {searchResults.map((task) => (
                  <button className="picker-item" key={task.id} onClick={() => linkMutation.mutate(task.id)}>
                    <span className="project-dot" style={{ background: task.projectColor }} />
                    {task.text}
                  </button>
                ))}
                {debouncedQuery.trim() && searchResults.length === 0 && <div className="picker-empty">{t('journalDay.noMatchingTasks')}</div>}
              </div>
            )}
          </div>
        </div>
      </div>

        </>
      )}

      <Backlinks kind="journal" id={date} />

      <HistoryPanel path={`journal/${year}/${date}.md`} onReverted={invalidateEntry} taskTitles={taskTitles} />
    </div>
  );
}
