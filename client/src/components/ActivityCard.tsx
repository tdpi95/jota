import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import * as api from '../api/client';
import { clientLabel, startOfDayIso } from '../lib/activity';
import ActivityList from './ActivityList';

/**
 * The Dashboard's activity line (milestone 46): what assistants changed
 * today — "Claude Code made 3 changes, Codex 1" — expandable to the list
 * with diffs and Undo, plus memory proposals waiting for review. Hidden
 * when git isn't installed (there's no history to show).
 */
export default function ActivityCard({ date }: { date: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const since = startOfDayIso(date);
  const { data } = useQuery({
    queryKey: ['activity', 'assistants', since],
    queryFn: () => api.getActivity({ since, actor: 'assistant', limit: 100 }),
  });
  if (!data?.available) return null;

  const total = data.counts.assistants.reduce((sum, a) => sum + a.count, 0);
  const parts = data.counts.assistants.map((a) =>
    t('activity.card.clientChanges', { count: a.count, client: a.client ? clientLabel(a.client) : t('activity.anAssistant') }),
  );

  return (
    <section className="dashboard-section activity-card" aria-label={t('activity.card.label')}>
      <div className="activity-card-line">
        <span className="activity-card-summary">
          {total > 0 ? t('activity.card.today', { list: parts.join(', ') }) : t('activity.card.none')}
        </span>
        {data.pendingMemories > 0 && (
          <Link to="/memory" className="activity-card-pending">
            {t('activity.card.pending', { count: data.pendingMemories })}
          </Link>
        )}
        <span className="activity-card-links">
          {total > 0 && (
            <button type="button" className="daily-plan-link-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              {open ? t('activity.card.hide') : t('activity.card.show')}
            </button>
          )}
          <Link to="/activity" className="daily-plan-edit">
            {t('activity.card.all')}
          </Link>
        </span>
      </div>
      {open && total > 0 && <ActivityList items={data.items} />}
    </section>
  );
}
