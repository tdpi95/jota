import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { formatTimestamp } from '../lib/date';
import { AUTO_SYNC_INTERVALS } from '../types';

const POLL_INTERVAL_MS = 15_000;

interface AutoSyncFieldProps {
  /** Which provider's panel this sits in — git-remote has no conflict list
   * of its own outside a manual pull's result, so this lists the files. */
  provider: 'git-remote' | 'webdav';
  /** Called when a new auto sync run finishes, so the panel can refresh its
   * counts and conflict list. */
  onRunFinished: () => void;
}

/**
 * Settings' Auto sync control (PLAN.md "Auto sync"): Off or an interval, for
 * the active workspace's active provider, plus how the last run went. The
 * sync itself runs in the server on its own timer, window open or not.
 */
export default function AutoSyncField({ provider, onRunFinished }: AutoSyncFieldProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ['sync', 'auto'], queryFn: api.getAutoSync, refetchInterval: POLL_INTERVAL_MS });
  const mutation = useMutation({
    mutationFn: (intervalMinutes: number | null) => api.setAutoSync(intervalMinutes),
    onSuccess: (data) => queryClient.setQueryData(['sync', 'auto'], data),
  });

  const status = query.data;
  const lastRun = status?.lastRun ?? null;
  const intervalMinutes = status?.intervalMinutes ?? null;

  // `undefined` until the first load, so the run already on record when the
  // page opens isn't treated as a new one.
  const seenRunAt = useRef<string | null | undefined>(undefined);
  const lastRunAt = lastRun?.at ?? null;
  useEffect(() => {
    if (query.data === undefined) return;
    if (seenRunAt.current !== undefined && seenRunAt.current !== lastRunAt) onRunFinished();
    seenRunAt.current = lastRunAt;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRunAt, query.data]);

  const options: (number | null)[] = [null, ...AUTO_SYNC_INTERVALS];

  return (
    <div className="sync-auto">
      <div className="sync-field" style={{ marginBottom: 8 }}>
        <label>{t('settings.sync.auto.label')}</label>
        <div className="lang-picker" role="radiogroup" aria-label={t('settings.sync.auto.label') ?? undefined}>
          {options.map((minutes) => (
            <button
              key={minutes ?? 'off'}
              type="button"
              role="radio"
              aria-checked={intervalMinutes === minutes}
              className={`ws-row-btn ${intervalMinutes === minutes ? 'is-active' : ''}`}
              disabled={status === undefined || mutation.isPending}
              onClick={() => mutation.mutate(minutes)}
            >
              {minutes === null ? t('settings.sync.auto.off') : t('settings.sync.auto.every', { count: minutes })}
            </button>
          ))}
        </div>
      </div>
      <p className="empty-note">{t('settings.sync.auto.hint')}</p>
      {intervalMinutes !== null && (
        <div className="sync-status">
          {status?.running ? (
            <span className="sync-checking">
              <span className="spinner" />
              {t('settings.sync.auto.running')}
            </span>
          ) : lastRun === null ? (
            t('settings.sync.auto.noRunYet')
          ) : !lastRun.ok ? (
            <span className="sync-test-result is-error">{t('settings.sync.auto.lastFailed', { time: formatTimestamp(lastRun.at), error: lastRun.error })}</span>
          ) : lastRun.conflicts.length > 0 ? (
            <span className="sync-test-result is-error">{t('settings.sync.auto.lastConflicts', { time: formatTimestamp(lastRun.at), count: lastRun.conflicts.length })}</span>
          ) : (
            t('settings.sync.auto.lastOk', { time: formatTimestamp(lastRun.at) })
          )}
        </div>
      )}
      {provider === 'git-remote' && lastRun?.ok && lastRun.conflicts.length > 0 && (
        <div className="field-error" style={{ marginTop: 10 }}>
          {t('settings.sync.conflictNotice')}
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {lastRun.conflicts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      {mutation.isError && <div className="field-error" style={{ marginTop: 10 }}>{t('settings.sync.auto.saveFailed')}</div>}
    </div>
  );
}
