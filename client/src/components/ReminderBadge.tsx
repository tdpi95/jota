import { useTranslation } from 'react-i18next';

import { formatDueShort, todayStr } from '../lib/date';

/** Read-only bell badge for a task's pending `@remind(...)`: just the time
 * when it's today, otherwise the short date + time. Renders nothing without
 * a reminder (a fired reminder is removed from the task). A reminder already
 * in the past (the app wasn't running when it came due) is muted; it fires
 * on the scheduler's next tick. */
export default function ReminderBadge({ remind }: { remind: string | null }) {
  const { t, i18n } = useTranslation();
  if (!remind) return null;
  const language = i18n.language === 'vi' ? 'vi' : 'en';
  const [date, time] = remind.split('T');
  const label = date === todayStr() ? time : `${formatDueShort(date, language)} ${time}`;
  const past = new Date(`${remind}:00`).getTime() <= Date.now();
  return (
    <span className={`reminder-badge ${past ? 'past' : ''}`} title={t('reminder.badgeTitle', { time: `${date} ${time}` })}>
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      {label}
    </span>
  );
}
