import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import type { AlertChannelName, ReminderSettings } from '../api/client';
import { browserNotificationsSupported } from '../lib/alertNotifications';
import TimeInput from './TimeInput';

const DEFAULT_REMINDER: ReminderSettings = { enabled: true, time: '20:00' };

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Settings → Alerts (milestone 42, PLAN.md "Alerts"): the daily journal
 * reminder, the time zone alerts use, the Telegram/Zalo bot, this
 * workspace's alerts switch, and browser notifications for an open window.
 */
export default function AlertSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  // --- Daily journal reminder ---
  const reminderQuery = useQuery({ queryKey: ['reminderSettings'], queryFn: api.getReminderSettings });
  const reminder = reminderQuery.data ?? (reminderQuery.isError ? DEFAULT_REMINDER : null);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const reminderMutation = useMutation({
    mutationFn: api.setReminderSettings,
    onMutate: (next) => {
      setReminderError(null);
      queryClient.setQueryData(['reminderSettings'], next);
    },
    onSuccess: (data) => queryClient.setQueryData(['reminderSettings'], data),
    onError: () => {
      setReminderError(t('settings.reminder.saveFailed'));
      queryClient.invalidateQueries({ queryKey: ['reminderSettings'] });
    },
  });

  // --- Time zone ---
  const timeZoneQuery = useQuery({ queryKey: ['timeZone'], queryFn: api.getTimeZone });
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [zoneDraft, setZoneDraft] = useState('');
  useEffect(() => {
    if (timeZoneQuery.data) setZoneDraft(timeZoneQuery.data.configured ?? '');
  }, [timeZoneQuery.data]);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const timeZoneMutation = useMutation({
    mutationFn: (zone: string | null) => api.setTimeZone(zone),
    onMutate: () => setZoneError(null),
    onSuccess: (data) => queryClient.setQueryData(['timeZone'], data),
    onError: (err) => setZoneError(errorText(err)),
  });

  // --- Bot ---
  const botQuery = useQuery({
    queryKey: ['alertBot'],
    queryFn: api.getAlertBot,
    // While pairing, watch for the code to arrive.
    refetchInterval: (query) => (query.state.data?.pairing ? 3000 : false),
  });
  const bot = botQuery.data;
  const [channel, setChannel] = useState<AlertChannelName>('telegram');
  const [token, setToken] = useState('');
  const [botError, setBotError] = useState<string | null>(null);
  const [botNotice, setBotNotice] = useState<string | null>(null);
  const onBot = {
    onMutate: () => {
      setBotError(null);
      setBotNotice(null);
    },
    onSuccess: (data: api.AlertBotStatus | void) => {
      if (data) queryClient.setQueryData(['alertBot'], data);
      else queryClient.invalidateQueries({ queryKey: ['alertBot'] });
    },
    onError: (err: unknown) => setBotError(errorText(err)),
  };
  const connectMutation = useMutation({
    mutationFn: () => api.connectAlertBot(channel, token),
    ...onBot,
    onSuccess: (data: api.AlertBotStatus) => {
      setToken('');
      queryClient.setQueryData(['alertBot'], data);
    },
  });
  const disconnectMutation = useMutation({ mutationFn: api.disconnectAlertBot, ...onBot });
  const pairingMutation = useMutation({ mutationFn: api.restartAlertPairing, ...onBot });
  const modeMutation = useMutation({ mutationFn: api.setTelegramMode, ...onBot });
  const testMutation = useMutation({
    mutationFn: api.sendTestAlert,
    onMutate: onBot.onMutate,
    onSuccess: () => setBotNotice(t('settings.alerts.bot.testSent')),
    onError: onBot.onError,
  });

  // --- This workspace ---
  const workspaceQuery = useQuery({ queryKey: ['workspaceAlerts'], queryFn: api.getWorkspaceAlerts });
  const workspaceMutation = useMutation({
    mutationFn: api.setWorkspaceAlerts,
    onSuccess: (data) => queryClient.setQueryData(['workspaceAlerts'], data),
  });

  // --- Browser notifications ---
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(
    browserNotificationsSupported() ? Notification.permission : 'unsupported',
  );

  const tz = timeZoneQuery.data;
  const workspace = workspaceQuery.data;

  return (
    <div className="settings-section">
      <div className="section-title">{t('settings.alerts.sectionTitle')}</div>
      <p className="empty-note" style={{ marginTop: 0 }}>
        {t('settings.alerts.intro')}
      </p>

      <div className="sync-panel" style={{ maxWidth: 520 }}>
        <div className="sync-field">
          <label>{t('settings.reminder.sectionTitle')}</label>
          <div className="form-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <input
              type="checkbox"
              id="reminder-enabled"
              checked={reminder?.enabled ?? false}
              disabled={!reminder}
              onChange={(e) =>
                reminderMutation.mutate({ enabled: e.target.checked, time: e.target.checked ? (reminder?.time ?? DEFAULT_REMINDER.time) : null })
              }
              style={{ width: 'auto' }}
            />
            <label htmlFor="reminder-enabled" style={{ textTransform: 'none', fontSize: 12.5, letterSpacing: 0 }}>
              {t('settings.reminder.enabledLabel')}
            </label>
          </div>
          <div style={{ maxWidth: 160 }}>
            <TimeInput
              value={reminder?.time ?? DEFAULT_REMINDER.time ?? ''}
              disabled={!reminder?.enabled}
              onChange={(time) => reminderMutation.mutate({ enabled: true, time })}
            />
          </div>
          {reminderError && <div className="field-error">{reminderError}</div>}
        </div>

        <div className="sync-field">
          <label htmlFor="alerts-time-zone">{t('settings.alerts.timeZone.label')}</label>
          {tz && !tz.editable && <p className="empty-note" style={{ margin: 0 }}>{t('settings.alerts.timeZone.followsComputer', { zone: tz.timeZone })}</p>}
          {tz?.editable && (
            <>
              <form
                className="sync-actions"
                onSubmit={(e) => {
                  e.preventDefault();
                  timeZoneMutation.mutate(zoneDraft.trim() || null);
                }}
              >
                <input
                  id="alerts-time-zone"
                  value={zoneDraft}
                  placeholder={tz.systemTimeZone}
                  onChange={(e) => setZoneDraft(e.target.value)}
                  spellCheck={false}
                />
                <button type="submit" className="btn-primary" disabled={timeZoneMutation.isPending || zoneDraft.trim() === (tz.configured ?? '')}>
                  {t('settings.alerts.timeZone.save')}
                </button>
              </form>
              <p className="empty-note" style={{ margin: '4px 0 0' }}>
                {t('settings.alerts.timeZone.current', { zone: tz.timeZone })}
                {browserZone && browserZone !== tz.timeZone && (
                  <>
                    {' '}
                    <button type="button" className="ws-row-btn" onClick={() => timeZoneMutation.mutate(browserZone)}>
                      {t('settings.alerts.timeZone.useBrowser', { zone: browserZone })}
                    </button>
                  </>
                )}
              </p>
            </>
          )}
          {zoneError && <div className="field-error">{zoneError}</div>}
        </div>

        <div className="sync-field">
          <label>{t('settings.alerts.bot.label')}</label>
          {bot && !bot.channel && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                connectMutation.mutate();
              }}
            >
              <div className="lang-picker" role="radiogroup" aria-label={t('settings.alerts.bot.label')} style={{ marginBottom: 8 }}>
                {(['telegram', 'zalo'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={channel === c}
                    className={`ws-row-btn ${channel === c ? 'is-active' : ''}`}
                    onClick={() => setChannel(c)}
                  >
                    {t(`settings.alerts.bot.channel.${c}`)}
                  </button>
                ))}
              </div>
              <p className="empty-note" style={{ margin: '0 0 6px' }}>
                {t(`settings.alerts.bot.howTo.${channel}`)}
              </p>
              <div className="sync-actions">
                <input
                  type="password"
                  autoComplete="off"
                  value={token}
                  placeholder={t('settings.alerts.bot.tokenPlaceholder') ?? undefined}
                  aria-label={t('settings.alerts.bot.tokenLabel')}
                  onChange={(e) => setToken(e.target.value)}
                />
                <button type="submit" className="btn-primary" disabled={!token.trim() || connectMutation.isPending}>
                  {connectMutation.isPending ? t('settings.alerts.bot.connecting') : t('settings.alerts.bot.connect')}
                </button>
              </div>
            </form>
          )}

          {bot?.channel && (
            <>
              <p className="alert-status">
                {bot.paired
                  ? t('settings.alerts.bot.paired', { channel: t(`settings.alerts.bot.channel.${bot.channel}`), name: bot.botName ?? '' })
                  : t('settings.alerts.bot.connected', { channel: t(`settings.alerts.bot.channel.${bot.channel}`), name: bot.botName ?? '' })}
              </p>
              {bot.pairing && (
                <div className="alert-pairing">
                  <p style={{ margin: 0 }}>{t(`settings.alerts.bot.pairingHint.${bot.channel}`, { name: bot.botName ?? '' })}</p>
                  <div className="alert-pairing-code">{bot.pairing.code}</div>
                  {bot.pairing.link && (
                    <a href={bot.pairing.link} target="_blank" rel="noreferrer">
                      {t('settings.alerts.bot.openTelegram')}
                    </a>
                  )}
                  <p className="empty-note" style={{ margin: '4px 0 0' }}>
                    {t('settings.alerts.bot.waiting')}
                  </p>
                </div>
              )}
              {!bot.paired && !bot.pairing && <p className="empty-note">{t('settings.alerts.bot.pairingExpired')}</p>}
              <div className="sync-actions" style={{ flexWrap: 'wrap' }}>
                {bot.paired && (
                  <button type="button" className="btn-primary" onClick={() => testMutation.mutate()} disabled={testMutation.isPending}>
                    {t('settings.alerts.bot.test')}
                  </button>
                )}
                {(bot.paired || !bot.pairing) && (
                  <button type="button" className="btn-secondary" onClick={() => pairingMutation.mutate()} disabled={pairingMutation.isPending}>
                    {bot.paired ? t('settings.alerts.bot.repair') : t('settings.alerts.bot.newCode')}
                  </button>
                )}
                <button type="button" className="btn-secondary" onClick={() => disconnectMutation.mutate()} disabled={disconnectMutation.isPending}>
                  {t('settings.alerts.bot.disconnect')}
                </button>
              </div>

              {bot.channel === 'telegram' && bot.paired && (
                <div style={{ marginTop: 10 }}>
                  <div className="lang-picker" role="radiogroup" aria-label={t('settings.alerts.bot.modeLabel')}>
                    {(['polling', 'webhook'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={bot.telegramMode === mode}
                        className={`ws-row-btn ${bot.telegramMode === mode ? 'is-active' : ''}`}
                        disabled={modeMutation.isPending || (mode === 'webhook' && !bot.webhookAvailable)}
                        onClick={() => bot.telegramMode !== mode && modeMutation.mutate(mode)}
                      >
                        {t(`settings.alerts.bot.mode.${mode}`)}
                      </button>
                    ))}
                  </div>
                  <p className="empty-note" style={{ margin: '4px 0 0' }}>
                    {bot.webhookAvailable ? t('settings.alerts.bot.modeHint', { url: bot.webhookUrl }) : t('settings.alerts.bot.webhookUnavailable')}
                  </p>
                  {bot.webhookInfo && (
                    <p className="empty-note" style={{ margin: '4px 0 0' }}>
                      {t('settings.alerts.bot.webhookInfo', { count: bot.webhookInfo.pendingUpdates })}
                      {bot.webhookInfo.lastError && ` ${t('settings.alerts.bot.webhookLastError', { error: bot.webhookInfo.lastError })}`}
                    </p>
                  )}
                </div>
              )}
              {bot.lastError && <div className="field-error">{t('settings.alerts.bot.receiveError', { error: bot.lastError })}</div>}
            </>
          )}
          {botNotice && <p className="empty-note" style={{ margin: '6px 0 0' }}>{botNotice}</p>}
          {botError && <div className="field-error">{botError}</div>}
        </div>

        {workspace && (
          <div className="sync-field">
            <div className="form-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 0 }}>
              <input
                type="checkbox"
                id="workspace-alerts"
                checked={workspace.enabled}
                disabled={workspaceMutation.isPending}
                onChange={(e) => workspaceMutation.mutate(e.target.checked)}
                style={{ width: 'auto' }}
              />
              <label htmlFor="workspace-alerts" style={{ textTransform: 'none', fontSize: 12.5, letterSpacing: 0 }}>
                {t('settings.alerts.workspace.label')}
              </label>
            </div>
            <p className="empty-note" style={{ margin: '4px 0 0' }}>
              {t('settings.alerts.workspace.hint')}
            </p>
            {workspace.enabled && workspace.syncConfigured && <div className="field-warning">{t('settings.alerts.workspace.syncWarning')}</div>}
          </div>
        )}

        {permission !== 'unsupported' && (
          <div className="sync-field" style={{ marginBottom: 0 }}>
            <label>{t('settings.alerts.browser.label')}</label>
            {permission === 'granted' && <p className="empty-note" style={{ margin: 0 }}>{t('settings.alerts.browser.on')}</p>}
            {permission === 'denied' && <p className="empty-note" style={{ margin: 0 }}>{t('settings.alerts.browser.blocked')}</p>}
            {permission === 'default' && (
              <button type="button" className="btn-secondary" onClick={() => void Notification.requestPermission().then(setPermission)}>
                {t('settings.alerts.browser.allow')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
