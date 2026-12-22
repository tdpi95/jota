import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { formatTimestamp } from '../lib/date';

/**
 * Settings → Calendars (milestone 49): read-only calendar feeds from their
 * secret iCal links. The link goes one way: the server never sends it back,
 * so a saved feed shows only its name and host.
 */
export default function CalendarFeedSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const { data } = useQuery({ queryKey: ['calendar-feeds'], queryFn: api.listCalendarFeeds });
  const feeds = data?.feeds ?? [];

  const refreshViews = () => {
    for (const key of [['calendar-feeds'], ['schedule'], ['today']]) queryClient.invalidateQueries({ queryKey: key });
  };
  const add = useMutation({
    mutationFn: () => api.addCalendarFeed({ url: url.trim(), name: name.trim() || undefined }),
    onSuccess: () => {
      setUrl('');
      setName('');
      refreshViews();
    },
  });
  const remove = useMutation({ mutationFn: api.removeCalendarFeed, onSuccess: refreshViews });
  const refresh = useMutation({ mutationFn: api.refreshCalendarFeeds, onSuccess: refreshViews });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (url.trim() && !add.isPending) add.mutate();
  }

  return (
    <div className="settings-section">
      <div className="section-title">{t('settings.calendars.sectionTitle')}</div>
      <p className="empty-note">{t('settings.calendars.intro')}</p>

      {feeds.length > 0 && (
        <ul className="calendar-feed-list">
          {feeds.map((feed) => (
            <li className="calendar-feed-row" key={feed.id}>
              <div className="calendar-feed-info">
                <strong>{feed.name}</strong>
                <span className="empty-note">
                  {feed.host}
                  {feed.fetchedAt && ` · ${t('settings.calendars.updated', { time: formatTimestamp(feed.fetchedAt) })}`}
                </span>
                {feed.error && <span className="field-error">{t('settings.calendars.lastError', { error: feed.error })}</span>}
              </div>
              <button
                type="button"
                className="ws-row-btn"
                aria-label={`${t('settings.calendars.remove')}: ${feed.name}`}
                disabled={remove.isPending}
                onClick={() => remove.mutate(feed.id)}
              >
                {t('settings.calendars.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form className="sync-panel" style={{ maxWidth: 520 }} onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="calendar-feed-url">{t('settings.calendars.urlLabel')}</label>
          <input
            id="calendar-feed-url"
            type="password"
            autoComplete="off"
            placeholder="https://…/basic.ics"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <div className="reminder-field-hint">{t('settings.calendars.urlHint')}</div>
        </div>
        <div className="form-field">
          <label htmlFor="calendar-feed-name">{t('settings.calendars.nameLabel')}</label>
          <input id="calendar-feed-name" type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="form-actions calendar-feed-actions">
          <button type="submit" className="btn-primary" disabled={!url.trim() || add.isPending}>
            {add.isPending ? t('settings.calendars.adding') : t('settings.calendars.add')}
          </button>
          {feeds.length > 0 && (
            <button type="button" className="btn-secondary" disabled={refresh.isPending} onClick={() => refresh.mutate()}>
              {t('settings.calendars.refresh')}
            </button>
          )}
        </div>
        {(add.error ?? remove.error ?? refresh.error) && (
          <p className="field-error">{(add.error ?? remove.error ?? refresh.error)!.message}</p>
        )}
      </form>
    </div>
  );
}
