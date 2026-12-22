import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { forgetBrowserState, getAuth } from '../lib/auth';
import { flushPendingSaves } from '../lib/workspaceScope';
import PasswordFields, { passwordReady } from './PasswordFields';

/** A form that sends itself once, showing what went wrong. */
function AuthForm({ ready, action, submitLabel, children }: { ready: boolean; action: () => Promise<void>; submitLabel: string; children: ReactNode }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    action().catch((err: unknown) => {
      const code = err instanceof api.ApiError ? err.code : undefined;
      const known = code && ['wrong-login', 'temporary-expired', 'too-many-attempts', 'wrong-password'].includes(code);
      setError(known ? t(`auth.errors.${code}`) : err instanceof api.ApiError ? err.message : t('auth.errors.offline'));
      setBusy(false);
    });
  }
  return (
    <form onSubmit={submit}>
      {children}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={!ready || busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

function LoginForm({ onDone }: { onDone: () => void | Promise<void> }) {
  const { t } = useTranslation();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  return (
    <AuthForm
      ready={login.trim() !== '' && password !== ''}
      submitLabel={t('auth.signIn')}
      action={async () => {
        await api.signIn({ login: login.trim(), password });
        await onDone();
      }}
    >
      <div className="form-field">
        <label htmlFor="login">{t('auth.login')}</label>
        <input id="login" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus value={login} onChange={(e) => setLogin(e.target.value)} />
      </div>
      <div className="form-field">
        <label htmlFor="password">{t('auth.password')}</label>
        <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
    </AuthForm>
  );
}

function SetupForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  return (
    <AuthForm
      ready={code.trim() !== '' && username.trim() !== '' && passwordReady(password, again)}
      submitLabel={t('auth.setup.submit')}
      action={() => api.setUpServer({ code, username, email: email.trim() || undefined, password }).then(onDone)}
    >
      <div className="form-field">
        <label htmlFor="setup-code">{t('auth.setup.code')}</label>
        <input id="setup-code" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
        <div className="reminder-field-hint">{t('auth.setup.codeHint')}</div>
      </div>
      <div className="form-field">
        <label htmlFor="setup-username">{t('auth.username')}</label>
        <input id="setup-username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
        <div className="reminder-field-hint">{t('auth.usernameHint')}</div>
      </div>
      <div className="form-field">
        <label htmlFor="setup-email">{t('auth.emailOptional')}</label>
        <input id="setup-email" type="text" inputMode="email" autoComplete="email" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <PasswordFields password={password} again={again} onPassword={setPassword} onAgain={setAgain} />
    </AuthForm>
  );
}

/** First sign-in: the temporary password is replaced before anything else. */
function FirstPasswordForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  return (
    <AuthForm ready={current !== '' && passwordReady(password, again)} submitLabel={t('auth.first.submit')} action={() => api.changePassword({ currentPassword: current, newPassword: password }).then(onDone)}>
      <div className="form-field">
        <label htmlFor="temporary-password">{t('auth.first.temporary')}</label>
        <input id="temporary-password" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <PasswordFields password={password} again={again} onPassword={setPassword} onAgain={setAgain} />
    </AuthForm>
  );
}

export function AuthCard({ title, intro, wide = false, children }: { title: string; intro: string; wide?: boolean; children?: ReactNode }) {
  return (
    <main className="auth-screen">
      <div className={wide ? 'modal auth-card auth-card-wide' : 'modal auth-card'}>
        <img src="/icons/icon-192.png" alt="" width={48} height={48} />
        <h1>{title}</h1>
        <p className="empty-note">{intro}</p>
        {children}
      </div>
    </main>
  );
}

/** Shown instead of the app until someone is signed in. Reloads when done,
 * so the app starts with that person's own language and settings. */
export default function AuthScreen({ status }: { status: api.AuthStatus }) {
  const { t } = useTranslation();
  const reload = () => window.location.reload();
  if (status.mustChangePassword) {
    return (
      <AuthCard title={t('auth.first.title', { name: status.account?.username })} intro={t('auth.first.intro')}>
        <FirstPasswordForm onDone={reload} />
      </AuthCard>
    );
  }
  if (status.setupNeeded) {
    return (
      <AuthCard title={t('auth.setup.title')} intro={t('auth.setup.intro')}>
        <SetupForm onDone={reload} />
      </AuthCard>
    );
  }
  if (status.method === 'proxy') return <AuthCard title={t('auth.noAccount.title')} intro={t('auth.noAccount.intro')} />;
  return (
    <AuthCard title={t('auth.title')} intro={t('auth.intro')}>
      <LoginForm onDone={reload} />
    </AuthCard>
  );
}

/** When a session ends while jota is open: sign in on top of the page, so
 * text that isn't saved yet stays where it is. */
export function SignInAgain() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  useEffect(() => api.onSignedOut(() => setOpen(true)), []);
  if (!open) return null;
  return (
    <div className="modal-overlay">
      <div className="modal auth-card" role="dialog" aria-modal="true" aria-label={t('auth.again.title')}>
        <h1>{t('auth.again.title')}</h1>
        <p className="empty-note">{t('auth.again.intro')}</p>
        <LoginForm
          onDone={async () => {
            const now = await api.getAuthStatus();
            if (now.account?.id === getAuth()?.account?.id && !now.mustChangePassword) {
              setOpen(false);
              await flushPendingSaves(); // what couldn't be saved meanwhile
              await queryClient.invalidateQueries();
            } else {
              forgetBrowserState();
              window.location.assign('/');
            }
          }}
        />
      </div>
    </div>
  );
}
