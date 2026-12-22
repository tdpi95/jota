import { useTranslation } from 'react-i18next';

export const MIN_PASSWORD_LENGTH = 10;

export const passwordReady = (password: string, again: string) => password.length >= MIN_PASSWORD_LENGTH && password === again;

/** A new password, typed twice. */
export default function PasswordFields({ password, again, onPassword, onAgain }: { password: string; again: string; onPassword: (v: string) => void; onAgain: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="form-field">
        <label htmlFor="new-password">{t('auth.newPassword')}</label>
        <input id="new-password" type="password" autoComplete="new-password" value={password} onChange={(e) => onPassword(e.target.value)} />
        <div className="reminder-field-hint">{t('auth.passwordHint', { count: MIN_PASSWORD_LENGTH })}</div>
      </div>
      <div className="form-field">
        <label htmlFor="new-password-again">{t('auth.newPasswordAgain')}</label>
        <input id="new-password-again" type="password" autoComplete="new-password" value={again} onChange={(e) => onAgain(e.target.value)} />
        {again !== '' && !password.startsWith(again) && <div className="field-error">{t('auth.passwordsDiffer')}</div>}
      </div>
    </>
  );
}
