import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import * as api from '../api/client';
import { yearOf } from '../lib/date';
import { eventTime } from '../lib/schedule';
import { renderMarkdownToHtml } from '../lib/renderMarkdown';
import { useWikilinkPreview } from '../lib/useWikilinks';
import type { TaskStatus } from '../types';

/**
 * The Dashboard's plan card (milestone 45, PLAN.md "Daily plan"): today's
 * `## Plan` journal section rendered with live task chips, each with a
 * checkbox that completes the task. With no plan yet, a one-line summary of
 * what's due and a prompt to give an assistant, which plans the day with the
 * MCP `get_today` and `set_daily_plan` tools. The plan itself is edited in
 * the journal: this card never writes the journal.
 */
export default function DailyPlanCard({ date }: { date: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showPrompt, setShowPrompt] = useState(false);
  const [copied, setCopied] = useState(false);

  const { data } = useQuery({ queryKey: ['today', date], queryFn: () => api.getToday(date), refetchInterval: 5 * 60_000 });
  const plan = data?.plan?.markdown ?? '';
  const wikilinks = useWikilinkPreview(plan, { checkboxes: true });
  const journalPath = `/journal/${yearOf(date)}/${date}`;

  const statusMutation = useMutation({
    mutationFn: ({ slug, taskId, status }: { slug: string; taskId: string; status: TaskStatus }) => api.updateTask(slug, taskId, { status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['today'] });
      queryClient.invalidateQueries({ queryKey: ['habits'] });
      queryClient.invalidateQueries({ queryKey: ['wikilinks'] });
      queryClient.invalidateQueries({ queryKey: ['tasks', 'open'] });
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
  });

  function toggleTask(button: HTMLElement) {
    const taskId = button.dataset.toggleTask;
    if (!taskId || statusMutation.isPending) return;
    const ref = [...wikilinks.preview.resolved.values()].find((link) => link.ref?.kind === 'task' && link.ref.id === taskId)?.ref;
    if (!ref?.projectSlug || !ref.status) return;
    statusMutation.mutate({ slug: ref.projectSlug, taskId, status: ref.status === 'done' ? 'todo' : 'done' });
  }

  function onPlanClick(event: MouseEvent<HTMLDivElement>) {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-toggle-task]');
    if (button) {
      event.preventDefault();
      toggleTask(button);
      return;
    }
    wikilinks.handleClick(event);
  }

  function copyPrompt() {
    navigator.clipboard?.writeText(t('dashboard.plan.prompt')).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {
        /* clipboard refused: the prompt is still selectable */
      },
    );
  }

  if (!data) return null;
  const { counts, events } = data;
  const dueParts = [
    counts.overdue > 0 ? t('dashboard.plan.overdue', { count: counts.overdue }) : null,
    counts.dueToday > 0 ? t('dashboard.plan.dueToday', { count: counts.dueToday }) : null,
    counts.doing > 0 ? t('dashboard.plan.doing', { count: counts.doing }) : null,
  ].filter((part): part is string => part !== null);

  return (
    <section className="dashboard-section daily-plan-card" aria-labelledby="daily-plan-title">
      <div className="daily-plan-header">
        <h2 className="bucket-title daily-plan-title" id="daily-plan-title">
          {t('dashboard.plan.title')}
        </h2>
        <Link className="daily-plan-edit" to={journalPath}>
          {plan ? t('dashboard.plan.edit') : t('dashboard.plan.write')}
        </Link>
      </div>

      {plan ? (
        <div
          className="note-preview daily-plan-body"
          onClick={onPlanClick}
          dangerouslySetInnerHTML={{ __html: renderMarkdownToHtml(plan, undefined, wikilinks.preview) }}
        />
      ) : (
        <div className="daily-plan-empty">
          <p className="daily-plan-due">{dueParts.length > 0 ? dueParts.join(' · ') : t('dashboard.plan.nothingDue')}</p>
          <p className="daily-plan-hint">
            {t('dashboard.plan.hint')}{' '}
            <button type="button" className="daily-plan-link-btn" onClick={() => setShowPrompt((v) => !v)} aria-expanded={showPrompt}>
              {showPrompt ? t('dashboard.plan.hidePrompt') : t('dashboard.plan.showPrompt')}
            </button>
          </p>
          {showPrompt && (
            <div className="daily-plan-prompt">
              <pre>{t('dashboard.plan.prompt')}</pre>
              <button type="button" className="ws-row-btn" onClick={copyPrompt}>
                {copied ? t('settings.agentAccess.copied') : t('settings.agentAccess.copy')}
              </button>
            </div>
          )}
        </div>
      )}

      {events.length > 0 && (
        <ul className="day-events" aria-label={t('schedule.today')}>
          {events.map((event, i) => (
            <li className="day-event" key={`${event.start}-${i}`} title={event.calendar}>
              <span className="day-event-time">{eventTime(event, date, t('schedule.allDay'))}</span>
              <span className="day-event-title">
                {event.title || t('schedule.untitled')}
                {event.location && <span className="day-event-place"> · {event.location}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
