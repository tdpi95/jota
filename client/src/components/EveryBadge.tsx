import { useTranslation } from 'react-i18next';

import { everyLabel } from '../lib/every';

/** Read-only "repeats" badge for a recurring task (milestone 48). */
export default function EveryBadge({ every }: { every: string | null }) {
  const { t, i18n } = useTranslation();
  if (!every) return null;
  return (
    <span className="every-badge">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 2l4 4-4 4" />
        <path d="M3 11V9a3 3 0 0 1 3-3h15" />
        <path d="M7 22l-4-4 4-4" />
        <path d="M21 13v2a3 3 0 0 1-3 3H3" />
      </svg>
      {everyLabel(every, t, i18n.language)}
    </span>
  );
}
