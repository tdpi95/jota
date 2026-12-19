import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import * as api from '../api/client';
import { activityDetail, activityHref, canUndo, clientLabel } from '../lib/activity';
import { formatDateLong } from '../lib/date';
import type { ActivityItem } from '../types';

/**
 * Rows of the activity feed (milestone 46): when, who (you, which
 * assistant, jota, sync), what (the action and a link to the item), plus
 * the diff and Undo that the History panel offers per file — here across
 * the whole workspace. Undo is `POST /api/vault/revert/:commit`; a 409
 * ("undo the later change(s) first") is shown as-is.
 */
export default function ActivityList({ items, showDate = false }: { items: ActivityItem[]; showDate?: boolean }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'vi' ? 'vi' : 'en';
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<string | null>(null);

  // Titles for tasks and notes (the messages carry ids), project names.
  const targets = useMemo(
    () => [...new Set(items.flatMap((i) => (i.target && (i.target.kind === 'task' || i.target.kind === 'note') ? [i.target.id] : [])))],
    [items],
  );
  const linksQuery = useQuery({ queryKey: ['wikilinks', targets], queryFn: () => api.resolveLinks(targets), enabled: targets.length > 0 });
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const titleOf = (item: ActivityItem): string | null => {
    const target = item.target;
    if (!target) return null;
    if (target.kind === 'task' || target.kind === 'note') return linksQuery.data?.links.find((l) => l.target === target.id)?.ref?.title ?? target.id;
    if (target.kind === 'project') return projectsQuery.data?.projects.find((p) => p.slug === target.id)?.frontmatter.name ?? target.id;
    if (target.kind === 'journal') return formatDateLong(target.id, language);
    return target.id;
  };

  const diffQuery = useQuery({ queryKey: ['vaultDiff', expanded], queryFn: () => api.getVaultDiff(expanded as string), enabled: expanded !== null });
  const undo = useMutation({
    mutationFn: (commit: string) => api.revertVaultCommit(commit),
    // An undo can touch anything: refetch everything, like a workspace switch.
    onSuccess: () => {
      setExpanded(null);
      queryClient.invalidateQueries();
    },
  });

  const who = (item: ActivityItem): string => {
    if (item.actor === 'assistant') return item.client ? clientLabel(item.client) : t('activity.anAssistant');
    return t(`activity.actor.${item.actor}`);
  };
  const timeOf = (iso: string): string => {
    const d = new Date(iso);
    const time = d.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' });
    return showDate ? `${d.toLocaleDateString(language, { month: 'short', day: 'numeric' })}, ${time}` : time;
  };

  return (
    <div className="activity-list">
      {items.map((item) => {
        const href = activityHref(item);
        const title = titleOf(item);
        const detail = activityDetail(item);
        const isExpanded = expanded === item.commit;
        // An undo is labelled by what it undid: "Undid: Created note …".
        const isUndo = item.action === 'revert';
        const action = isUndo ? (item.summary.split(/\s+/)[0] ?? '') : item.action;
        const label = t(`activity.actions.${action}`, { defaultValue: action.replace(/_/g, ' ') });
        return (
          <div className={`activity-row${item.undoneBy ? ' is-undone' : ''}`} key={item.commit}>
            <div className="activity-row-head">
              <span className="activity-time">{timeOf(item.time)}</span>
              <span className={`activity-who actor-${item.actor}`}>{who(item)}</span>
              <span className="activity-what">
                {isUndo ? `${t('activity.undid')}: ${label}` : label}
                {title && (
                  <>
                    {' '}
                    {href ? (
                      <Link to={href.to} state={href.state} className="activity-target">
                        {title}
                      </Link>
                    ) : (
                      <span className="activity-target">{title}</span>
                    )}
                  </>
                )}
                {detail && <span className="activity-detail"> · {detail}</span>}
                {item.undoneBy && <span className="activity-undone">{t('activity.undone')}</span>}
              </span>
              <span className="activity-actions">
                <button
                  type="button"
                  className="icon-btn"
                  title={isExpanded ? t('historyPanel.hideDiff') : t('historyPanel.viewDiff')}
                  aria-label={isExpanded ? t('historyPanel.hideDiff') : t('historyPanel.viewDiff')}
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(isExpanded ? null : item.commit)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                </button>
                {canUndo(item) && (
                  <button
                    type="button"
                    className="icon-btn"
                    title={t('historyPanel.undoTooltip')}
                    aria-label={t('historyPanel.undoTooltip')}
                    disabled={undo.isPending}
                    onClick={() => window.confirm(t('historyPanel.confirmUndo', { message: `${who(item)}: ${label} ${title ?? ''}`.trim() })) && undo.mutate(item.commit)}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="1 4 1 10 7 10" />
                      <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
                    </svg>
                  </button>
                )}
              </span>
            </div>
            {isExpanded && <pre className="history-diff">{diffQuery.isLoading ? t('historyPanel.loadingDiff') : (diffQuery.data?.diff ?? '')}</pre>}
          </div>
        );
      })}
      {undo.isError && <p className="field-error">{undo.error instanceof api.ApiError ? undo.error.message : t('historyPanel.undoFailed')}</p>}
    </div>
  );
}
