import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import * as api from '../api/client';

/**
 * The alert bar (milestone 42): a page opened from an alert link carries
 * `?alert=<id>`, and this offers that reminder's Snooze 10 min / Done —
 * the same service the Telegram buttons call. Zalo has no buttons, so this
 * is how its alerts are acted on.
 */
export default function AlertBar() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const alertId = new URLSearchParams(location.search).get('alert');
  const [result, setResult] = useState<string | null>(null);

  const alertQuery = useQuery({
    queryKey: ['alert', alertId],
    queryFn: () => api.getAlert(alertId!),
    enabled: alertId !== null,
    retry: false,
  });
  const onDone = (message: string) => {
    setResult(message);
    queryClient.invalidateQueries({ queryKey: ['alert', alertId] });
    // The task changed on disk: let the page show it.
    queryClient.invalidateQueries({ queryKey: ['project'] });
    queryClient.invalidateQueries({ queryKey: ['projects'] });
  };
  const snoozeMutation = useMutation({
    mutationFn: () => api.snoozeAlert(alertId!),
    onSuccess: (data) => onDone(t('alertBar.snoozed', { time: data.alert.until })),
    onError: (err) => setResult(err instanceof Error ? err.message : String(err)),
  });
  const doneMutation = useMutation({
    mutationFn: () => api.completeAlert(alertId!),
    onSuccess: () => onDone(t('alertBar.done')),
    onError: (err) => setResult(err instanceof Error ? err.message : String(err)),
  });

  if (!alertId) return null;

  function dismiss() {
    const params = new URLSearchParams(location.search);
    params.delete('alert');
    const search = params.toString();
    setResult(null);
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true });
  }

  const alert = alertQuery.data?.alert;
  const busy = snoozeMutation.isPending || doneMutation.isPending;
  let status: string | null = result;
  if (!status && alert?.resolved) {
    status = alert.resolved.action === 'done' ? t('alertBar.done') : t('alertBar.snoozed', { time: alert.resolved.until ?? '' });
  }
  if (!status && alertQuery.isError) status = alertQuery.error instanceof Error ? alertQuery.error.message : t('alertBar.expired');

  return (
    <div className="alert-bar" role="status">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
        <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      </svg>
      <div className="alert-bar-text">
        {alert && <b>{alert.title}</b>}
        {alert?.lines[0] && <span className="empty-note"> · {alert.lines[0]}</span>}
        {status && <div className="alert-bar-status">{status}</div>}
      </div>
      {alert && !status && alert.canSnooze && (
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => snoozeMutation.mutate()}>
          {t('alertBar.snooze')}
        </button>
      )}
      {alert && !status && alert.canDone && (
        <button type="button" className="btn-primary" disabled={busy} onClick={() => doneMutation.mutate()}>
          {t('alertBar.markDone')}
        </button>
      )}
      <button type="button" className="ws-row-btn" aria-label={t('alertBar.dismiss')} onClick={dismiss}>
        ×
      </button>
    </div>
  );
}
