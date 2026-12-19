import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';

import * as api from '../api/client';

/**
 * `/a/:alertId` — where every alert's link points (milestone 42). Opens the
 * alert's workspace if another one is active, then goes to the page it's
 * about with `?alert=` so the alert bar shows its Snooze/Done.
 */
export default function AlertLinkPage() {
  const { t } = useTranslation();
  const { alertId } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!alertId) return;
    let cancelled = false;
    (async () => {
      try {
        const { alert } = await api.getAlert(alertId);
        const sep = alert.targetPath.includes('?') ? '&' : '?';
        const target = `${alert.targetPath}${sep}alert=${encodeURIComponent(alert.id)}`;
        if (alert.workspaceId) {
          const { workspace } = await api.getActiveWorkspace();
          if (workspace?.id !== alert.workspaceId) {
            // A full load rather than an in-app switch: switching swaps in
            // the other workspace's saved tabs, which would race this
            // navigation. On a fresh load the tabs keep an alert link.
            await api.openWorkspace(alert.workspaceId);
            if (!cancelled) window.location.replace(target);
            return;
          }
        }
        if (cancelled) return;
        navigate(target, { replace: true });
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [alertId, navigate]);

  if (!error) return <p className="placeholder-page">{t('alertBar.opening')}</p>;
  return (
    <div className="placeholder-page">
      <p>{error}</p>
      <Link to="/">{t('alertBar.home')}</Link>
    </div>
  );
}
