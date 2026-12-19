import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import ActivityList from '../components/ActivityList';
import { clientLabel, startOfDayIso } from '../lib/activity';
import { addDays, todayStr } from '../lib/date';
import type { ActivityActor } from '../types';

type Period = 'today' | 'week' | 'month' | 'all';
/** `assistant:<client>` picks one assistant; `assistant:` those with no recorded name. */
type Who = 'all' | ActivityActor | `assistant:${string}`;

const PERIODS: Period[] = ['today', 'week', 'month', 'all'];

/**
 * Every change to the workspace, newest first (milestone 46, PLAN.md
 * "Activity feed"): who made it, what it touched, its diff and Undo.
 * Filters by who (you, assistants, one assistant, jota) and by period.
 */
export default function ActivityPage() {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<Period>('week');
  const [who, setWho] = useState<Who>('all');

  const today = todayStr();
  const since =
    period === 'today' ? startOfDayIso(today) : period === 'week' ? startOfDayIso(addDays(today, -6)) : period === 'month' ? startOfDayIso(addDays(today, -29)) : undefined;
  const actor: ActivityActor | undefined = who === 'all' ? undefined : who.startsWith('assistant') ? 'assistant' : (who as ActivityActor);
  const client = who.startsWith('assistant:') ? who.slice('assistant:'.length) : undefined;

  const { data, isLoading } = useQuery({
    queryKey: ['activity', 'page', since ?? 'all', actor ?? 'all', client ?? ''],
    queryFn: () => api.getActivity({ since, actor, client, limit: 300 }),
  });
  // The "who" choices come from the unfiltered counts of the same window.
  const countsQuery = useQuery({ queryKey: ['activity', 'counts', since ?? 'all'], queryFn: () => api.getActivity({ since, limit: 1 }) });
  const counts = countsQuery.data?.counts;

  const whoOptions: { value: Who; label: string }[] = [
    { value: 'all', label: t('activity.page.everyone') },
    { value: 'you', label: t('activity.actor.you') },
    { value: 'assistant', label: t('activity.page.allAssistants') },
    ...(counts?.assistants ?? [])
      .filter((a) => a.client)
      .map((a) => ({ value: `assistant:${a.client}` as Who, label: clientLabel(a.client as string) })),
    { value: 'jota', label: t('activity.actor.jota') },
  ];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('activity.page.title')}</h1>
          <div className="page-sub">{t('activity.page.sub')}</div>
        </div>
      </div>

      {data && !data.available ? (
        <p className="empty-note">{t('activity.page.noGit')}</p>
      ) : (
        <>
          <div className="activity-filters">
            <div className="tag-filter-row" role="radiogroup" aria-label={t('activity.page.periodLabel')}>
              {PERIODS.map((p) => (
                <button key={p} type="button" role="radio" aria-checked={period === p} className={`tag-pill tag-pill-filter${period === p ? ' active' : ''}`} onClick={() => setPeriod(p)}>
                  {t(`activity.page.period.${p}`)}
                </button>
              ))}
            </div>
            <div className="tag-filter-row" role="radiogroup" aria-label={t('activity.page.whoLabel')}>
              {whoOptions.map((o) => (
                <button key={o.value} type="button" role="radio" aria-checked={who === o.value} className={`tag-pill tag-pill-filter${who === o.value ? ' active' : ''}`} onClick={() => setWho(o.value)}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          {isLoading && <p className="page-sub">{t('historyPanel.loading')}</p>}
          {data && data.items.length === 0 && <p className="empty-note">{t('activity.page.empty')}</p>}
          {data && data.items.length > 0 && <ActivityList items={data.items} showDate={period !== 'today'} />}
        </>
      )}
    </div>
  );
}
