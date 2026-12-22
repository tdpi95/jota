import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { forgetBrowserState, getAuth } from '../lib/auth';
import { flushPendingSaves } from '../lib/workspaceScope';
import PasswordFields, { passwordReady } from './PasswordFields';

/** Settings → Account (server mode, milestone 51). */
export default function AccountSettings() {
  const { t } = useTranslation();
  const auth = getAuth();
  const [changing, setChanging] = useState(false);
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');

  const change = useMutation({
    mutationFn: () => api.changePassword({ currentPassword: current, newPassword: password }),
    onSuccess: () => {
      setChanging(false);
      setCurrent('');
      setPassword('');
      setAgain('');
    },
  });
  const signOut = useMutation({
    mutationFn: async (everywhere: boolean) => {
      await flushPendingSaves();
      await api.signOut(everywhere);
    },
    onSuccess: () => {
      forgetBrowserState();
      window.location.assign('/');
    },
  });
  if (!auth?.account) return null;
  const { username, email } = auth.account;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (current && passwordReady(password, again) && !change.isPending) change.mutate();
  }

  return (
    <div className="settings-section">
      <div className="section-title">{t('settings.account.sectionTitle')}</div>
      <p className="empty-note">{t('settings.account.signedInAs', { name: email ? `${username} (${email})` : username })}</p>
      {auth.method === 'password' && (
        <>
          <div className="form-actions auth-actions">
            <button type="button" className="btn-secondary" aria-expanded={changing} onClick={() => setChanging((c) => !c)}>
              {t('settings.account.changePassword')}
            </button>
            <button type="button" className="btn-secondary" disabled={signOut.isPending} onClick={() => signOut.mutate(false)}>
              {t('settings.account.signOut')}
            </button>
            <button type="button" className="btn-secondary" disabled={signOut.isPending} onClick={() => signOut.mutate(true)}>
              {t('settings.account.signOutEverywhere')}
            </button>
          </div>
          {change.isSuccess && !changing && <p className="empty-note" role="status">{t('settings.account.changed')}</p>}
          {signOut.error && <p className="field-error">{signOut.error.message}</p>}
          {changing && (
            <form className="sync-panel" style={{ maxWidth: 520, marginTop: 12 }} onSubmit={submit}>
              <input type="text" autoComplete="username" value={username} readOnly hidden />
              <div className="form-field">
                <label htmlFor="current-password">{t('auth.currentPassword')}</label>
                <input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
              </div>
              <PasswordFields password={password} again={again} onPassword={setPassword} onAgain={setAgain} />
              {change.error && (
                <p className="field-error" role="alert">
                  {change.error instanceof api.ApiError && change.error.code === 'wrong-password' ? t('auth.errors.wrong-password') : change.error.message}
                </p>
              )}
              <div className="form-actions auth-actions">
                <button type="submit" className="btn-primary" disabled={!current || !passwordReady(password, again) || change.isPending}>
                  {t('common.save')}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
