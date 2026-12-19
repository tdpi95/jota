import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import * as api from '../api/client';
import { formatDateLong, todayStr, yearOf } from '../lib/date';
import type { SearchTargetState } from '../lib/searchTarget';
import { IS_MAC } from '../lib/shortcuts';
import { isNewTabClick, useTabsOptional } from '../lib/tabs';
import { toTask } from '../lib/tasks';
import type { IndexedTask, SearchLineMatch, SearchResult, TaskStatus } from '../types';
import Modal from './Modal';
import TaskRow from './TaskRow';

const SEARCH_DEBOUNCE_MS = 300;

/** Renders a `snippet()` excerpt's `**match**` markers as `<mark>` — the
 * only markup FTS5's snippet ever produces (PLAN.md "Search (cross-type
 * full-text)"), so a plain split-on-`**` is enough; no need for a real
 * markdown renderer for what is otherwise plain, already-escaped text. */
function renderSnippet(snippet: string): React.ReactNode {
  return snippet.split('**').map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part));
}

/** A matched line's excerpt with each hit wrapped in `<mark>`, using the
 * server's own `[start, end)` offsets — no marker parsing involved. */
function renderMatchText(match: SearchLineMatch): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let at = 0;
  match.ranges.forEach(([start, end], i) => {
    if (start > at) parts.push(match.text.slice(at, start));
    parts.push(<mark key={i}>{match.text.slice(start, end)}</mark>);
    at = end;
  });
  if (at < match.text.length) parts.push(match.text.slice(at));
  return parts;
}

/**
 * "Search everything" popup (PLAN.md "Search (cross-type full-text)") —
 * originally Dashboard-only, pulled out here (milestone 18 follow-up: "ctrl+K
 * doesn't work on other pages") so the global Cmd/Ctrl+K shortcut
 * (`KeyboardShortcuts.tsx`) can open the exact same popup from any page,
 * without duplicating the search/mutation logic. Fully self-contained —
 * fetches its own open-tasks list (for the clickable tag pills; a cheap
 * cache-hit when Dashboard has already loaded it, a real but small fetch
 * from anywhere else) and owns its own task mutations, same as
 * `QuickAddTaskModal`.
 */
export default function SearchModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'vi' ? 'vi' : 'en';
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const tabs = useTabsOptional();
  const today = todayStr();
  const year = yearOf(today);

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchQuery(searchQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const openTasksQuery = useQuery({ queryKey: ['tasks', 'open'], queryFn: api.getOpenTasks });
  const searchResultsQuery = useQuery({
    queryKey: ['search', debouncedSearchQuery],
    queryFn: () => api.search({ q: debouncedSearchQuery }),
    enabled: debouncedSearchQuery.trim().length > 0,
  });

  // Clickable tags in the popup — derived from open tasks, not a separate
  // fetch. Clicking one just runs it through the same text search (which
  // also matches tags), rather than a parallel filter path.
  const searchableTags = [...new Set((openTasksQuery.data?.tasks ?? []).flatMap((task) => task.tags))].sort();

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['tasks', 'open'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
    queryClient.invalidateQueries({ queryKey: ['calendar'] });
  }

  const updateTaskMutation = useMutation({
    mutationFn: ({ slug, taskId, values }: { slug: string; taskId: string; values: api.UpdateTaskInput }) =>
      api.updateTask(slug, taskId, values),
    onSuccess: invalidate,
  });
  const deleteTaskMutation = useMutation({
    mutationFn: ({ slug, taskId }: { slug: string; taskId: string }) => api.deleteTask(slug, taskId),
    onSuccess: invalidate,
  });
  const logTodayMutation = useMutation({
    mutationFn: (taskId: string) => api.linkTaskToJournal(year, today, taskId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['journalEntry', today] });
      queryClient.invalidateQueries({ queryKey: ['journalYear', year] });
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
  });

  function renderTaskRow(indexedTask: IndexedTask) {
    return (
      <TaskRow
        key={indexedTask.id}
        task={toTask(indexedTask)}
        project={{ name: indexedTask.projectName, color: indexedTask.projectColor, slug: indexedTask.projectSlug }}
        onStatusChange={(status: TaskStatus) =>
          updateTaskMutation.mutate({ slug: indexedTask.projectSlug, taskId: indexedTask.id, values: { status } })
        }
        onSave={(values) => updateTaskMutation.mutate({ slug: indexedTask.projectSlug, taskId: indexedTask.id, values })}
        onDelete={() => deleteTaskMutation.mutate({ slug: indexedTask.projectSlug, taskId: indexedTask.id })}
        onLogToday={() => logTodayMutation.mutate(indexedTask.id)}
      />
    );
  }

  /** Opens a result's page — at a specific body line when given, which the
   * page scrolls to and highlights (`lib/searchTarget.ts`). The popup closes:
   * it's a launcher, and would otherwise sit on top of the page it opened.
   * `newTab` (Cmd/Ctrl+click, Cmd/Ctrl+Enter, middle-click — milestone 38)
   * opens it in a new tab instead, still at the matched line. */
  function openResult(to: string, line?: number, newTab = false) {
    const state: SearchTargetState | undefined = line ? { searchLine: line } : undefined;
    onClose();
    if (newTab && tabs) tabs.openTab(to, state);
    else navigate(to, { state });
  }

  /** Whether a mouse event on a result asks for a new tab. */
  const wantsNewTab = (e: React.MouseEvent) => (e.type === 'auxclick' ? e.button === 1 : isNewTabClick(e));

  /** A task result reuses `renderTaskRow` exactly; a note/journal/project
   * result gets its own compact card — type badge, title/date, the matched
   * line(s) — and the whole card opens the result, at the first matching line
   * where there is one. Each extra matched line opens at its own line. */
  function renderSearchResult(r: SearchResult) {
    if (r.type === 'task') return renderTaskRow(r.task);

    const [title, to, badgeKey] =
      r.type === 'note'
        ? [r.note.title, `/notes/${r.note.slug}`, 'note']
        : r.type === 'project'
          ? [r.project.name, `/projects/${r.project.slug}`, 'project']
          : r.type === 'memory'
            ? [r.memory.description, `/memory?m=${encodeURIComponent(r.memory.slug)}`, 'memory']
            : [formatDateLong(r.date, language), `/journal/${yearOf(r.date)}/${r.date}`, 'journal'];
    const typeLabel = t(`dashboard.searchResultType.${badgeKey}`);
    const matches = r.matches ?? [];
    // A project's description and a memory's body are rendered text, not a
    // line editor — their matches show the excerpt but have no line to jump to.
    const jumpable = r.type !== 'project' && r.type !== 'memory';
    const firstLine = jumpable ? matches[0]?.line : undefined;
    const more = (r.totalMatches ?? matches.length) - matches.length;

    return (
      <div
        className="task-row search-result-row search-result-clickable"
        key={`${r.type}-${to}`}
        role="link"
        tabIndex={0}
        onClick={(e) => openResult(to, firstLine, wantsNewTab(e))}
        onAuxClick={(e) => e.button === 1 && openResult(to, firstLine, true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) openResult(to, firstLine, IS_MAC ? e.metaKey : e.ctrlKey);
        }}
      >
        <span className={`search-result-badge srr-${badgeKey}`}>{typeLabel}</span>
        <div className="task-main">
          <div className="task-title-row">
            <span className="task-title">{title}</span>
          </div>
          {matches.length > 0 ? (
            <div className="search-result-lines">
              {matches.map((m) => (
                <div
                  className="search-result-line"
                  key={m.line}
                  title={jumpable ? t('dashboard.searchResultGoToLine', { line: m.line }) : undefined}
                  onClick={
                    jumpable
                      ? (e) => {
                          e.stopPropagation();
                          openResult(to, m.line, wantsNewTab(e));
                        }
                      : undefined
                  }
                  onAuxClick={
                    jumpable
                      ? (e) => {
                          if (e.button !== 1) return;
                          e.stopPropagation();
                          openResult(to, m.line, true);
                        }
                      : undefined
                  }
                >
                  <span className="search-result-lineno">{m.line}</span>
                  <span className="search-result-line-text">{renderMatchText(m)}</span>
                </div>
              ))}
              {more > 0 && <div className="search-result-more">{t('dashboard.searchResultMore', { count: more })}</div>}
            </div>
          ) : (
            <div className="search-result-snippet">{renderSnippet(r.snippet)}</div>
          )}
        </div>
        <div className="task-actions">
          <span className="icon-btn" title={t('dashboard.searchResultGoTo', { type: typeLabel })} aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </span>
        </div>
      </div>
    );
  }

  return (
    <Modal title={t('dashboard.searchEverything')} onClose={onClose}>
      <input
        className="picker-input"
        placeholder={t('dashboard.searchPlaceholder')}
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        autoFocus
      />
      {searchableTags.length > 0 && (
        <div className="tag-filter-row search-tag-row">
          {searchableTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={`tag-pill tag-pill-filter ${searchQuery === tag ? 'active' : ''}`}
              onClick={() => setSearchQuery(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
      <div className="task-list search-results">
        {(searchResultsQuery.data?.results ?? []).map(renderSearchResult)}
        {debouncedSearchQuery.trim() && !searchResultsQuery.isFetching && searchResultsQuery.data?.results.length === 0 && (
          <div className="empty-note">{t('dashboard.noSearchResults')}</div>
        )}
        {!debouncedSearchQuery.trim() && <div className="empty-note">{t('dashboard.searchHint')}</div>}
      </div>
    </Modal>
  );
}
