import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { formatTimestamp } from '../lib/date';
import { getAuth } from '../lib/auth';
import Modal from './Modal';

/** The temporary password, shown this once. */
function TemporaryPassword({ name, password, onClose }: { name: string; password: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Modal title={t('settings.users.temporaryTitle', { name })} onClose={onClose}>
      <p>{t('settings.users.temporaryIntro')}</p>
      <code className="temporary-password">{password}</code>
      <div className="form-actions auth-actions">
        <button type="button" className="btn-primary" onClick={() => navigator.clipboard?.writeText(password).then(() => setCopied(true), () => {})}>
          {copied ? t('settings.agentAccess.copied') : t('settings.agentAccess.copy')}
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </Modal>
  );
}

function EditUser({ account, onClose, onSaved }: { account: api.Account; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation();
  const [email, setEmail] = useState(account.email ?? '');
  const [role, setRole] = useState(account.role);
  const [quota, setQuota] = useState(account.quotaMb === null ? '' : String(account.quotaMb));
  const save = useMutation({
    mutationFn: () => api.updateAccount(account.id, { email: email.trim() || null, role, quotaMb: quota.trim() === '' ? null : Number(quota) }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal title={account.username} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <div className="form-field">
          <label htmlFor="edit-email">{t('auth.emailOptional')}</label>
          <input id="edit-email" type="text" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <RoleField id="edit-role" role={role} onChange={setRole} />
        <div className="form-field">
          <label htmlFor="edit-quota">{t('settings.users.quota')}</label>
          <input id="edit-quota" type="text" inputMode="numeric" value={quota} onChange={(e) => setQuota(e.target.value.replace(/\D/g, ''))} />
          <div className="reminder-field-hint">{t('settings.users.quotaHint')}</div>
        </div>
        {save.error && <p className="field-error">{save.error.message}</p>}
        <div className="form-actions auth-actions">
          <button type="submit" className="btn-primary" disabled={save.isPending}>
            {t('common.save')}
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteUser({ account, onClose, onDeleted }: { account: api.Account; onClose: () => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const [files, setFiles] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.deleteAccount(account.id, files),
    onSuccess: () => {
      onDeleted();
      onClose();
    },
  });
  return (
    <Modal title={t('settings.users.deleteTitle', { name: account.username })} onClose={onClose}>
      <p>{t('settings.users.deleteIntro')}</p>
      <label className="auth-check">
        <input type="checkbox" checked={files} onChange={(e) => setFiles(e.target.checked)} /> {t('settings.users.deleteFiles')}
      </label>
      {remove.error && <p className="field-error">{remove.error.message}</p>}
      <div className="form-actions auth-actions">
        <button type="button" className="btn-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>
          {files ? t('settings.users.deleteWithFiles') : t('settings.users.delete')}
        </button>
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </Modal>
  );
}

function RoleField({ id, role, onChange }: { id: string; role: api.Account['role']; onChange: (role: api.Account['role']) => void }) {
  const { t } = useTranslation();
  return (
    <div className="form-field">
      <label htmlFor={id}>{t('settings.users.role')}</label>
      <select id={id} className="quick-add-select" value={role} onChange={(e) => onChange(e.target.value as api.Account['role'])}>
        <option value="user">{t('settings.users.roleUser')}</option>
        <option value="admin">{t('settings.users.roleAdmin')}</option>
      </select>
    </div>
  );
}

function PrivateHosts() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data } = useQuery({ queryKey: ['server-settings'], queryFn: api.getServerSettings });
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft((data?.allowedPrivateHosts ?? []).join(', ')), [data]);
  const save = useMutation({
    mutationFn: () => api.setServerSettings({ allowedPrivateHosts: draft.split(/[\s,]+/).filter(Boolean) }),
    onSuccess: (saved) => queryClient.setQueryData(['server-settings'], saved),
  });
  const changed = data !== undefined && draft !== data.allowedPrivateHosts.join(', ');
  return (
    <form
      className="sync-panel"
      style={{ maxWidth: 520, marginTop: 14 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && !save.isPending) save.mutate();
      }}
    >
      <div className="form-field">
        <label htmlFor="private-hosts">{t('settings.users.privateHosts')}</label>
        <input id="private-hosts" type="text" placeholder="nas.lan, 192.168.1.10" spellCheck={false} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="reminder-field-hint">{t('settings.users.privateHostsHint')}</div>
      </div>
      {save.error && <p className="field-error">{save.error.message}</p>}
      <div className="form-actions auth-actions">
        <button type="submit" className="btn-secondary" disabled={!changed || save.isPending}>
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}

/** Settings → Users, for admins (milestone 51). Shows accounts, never what's
 * in them. */
export default function UsersSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const me = getAuth()?.account;
  const isAdmin = me?.role === 'admin';
  const usersQuery = useQuery({ queryKey: ['users'], queryFn: api.listAccounts, enabled: isAdmin });
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<api.Account['role']>('user');
  const [temporary, setTemporary] = useState<{ name: string; password: string } | null>(null);
  const [editing, setEditing] = useState<api.Account | null>(null);
  const [deleting, setDeleting] = useState<api.Account | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['users'] });
  const show = ({ account, temporaryPassword }: api.AccountWithPassword) => {
    if (temporaryPassword) setTemporary({ name: account.username, password: temporaryPassword });
    refresh();
  };

  const add = useMutation({
    mutationFn: (useExistingFolder: boolean) => api.createAccount({ ...(login.includes('@') ? { email: login } : { username: login }), role, useExistingFolder }),
    onSuccess: (result) => {
      setLogin('');
      setRole('user');
      show(result);
    },
  });
  const reset = useMutation({ mutationFn: api.resetAccountPassword, onSuccess: show });
  const toggle = useMutation({ mutationFn: (a: api.Account) => api.updateAccount(a.id, { disabled: !a.disabled }), onSuccess: refresh });
  if (!isAdmin) return null;
  const folderExists = add.error instanceof api.ApiError && add.error.code === 'folder-exists';
  const error = reset.error ?? toggle.error ?? usersQuery.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (login.trim() && !add.isPending) add.mutate(false);
  }

  return (
    <div className="settings-section">
      <div className="section-title">{t('settings.users.sectionTitle')}</div>
      <p className="empty-note">{t('settings.users.intro')}</p>
      <ul className="calendar-feed-list users-list">
        {(usersQuery.data?.accounts ?? []).map((a) => (
          <li className="calendar-feed-row" key={a.id}>
            <div className="calendar-feed-info">
              <strong>
                {a.username}
                {a.id === me.id && ` ${t('settings.users.you')}`}
              </strong>
              <span className="empty-note">
                {[
                  a.email,
                  a.role === 'admin' && t('settings.users.roleAdmin'),
                  a.disabled && t('settings.users.disabled'),
                  a.temporary && t(a.temporaryExpired ? 'settings.users.temporaryExpired' : 'settings.users.temporary'),
                  `${(a.usedBytes / 1024 / 1024).toFixed(1)}${a.quotaMb === null ? '' : ` / ${a.quotaMb}`} MB`,
                  a.lastLoginAt && t('settings.users.lastLogin', { time: formatTimestamp(a.lastLoginAt) }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <div className="users-actions">
              <button type="button" className="ws-row-btn" aria-label={`${t('common.edit')}: ${a.username}`} onClick={() => setEditing(a)}>
                {t('common.edit')}
              </button>
              {a.id !== me.id && (
                <>
                  {getAuth()?.method === 'password' && (
                    <button
                      type="button"
                      className="ws-row-btn"
                      aria-label={`${t('settings.users.reset')}: ${a.username}`}
                      disabled={reset.isPending}
                      onClick={() => window.confirm(t('settings.users.confirmReset', { name: a.username })) && reset.mutate(a.id)}
                    >
                      {t('settings.users.reset')}
                    </button>
                  )}
                  <button type="button" className="ws-row-btn" aria-label={`${t(a.disabled ? 'settings.users.enable' : 'settings.users.disable')}: ${a.username}`} disabled={toggle.isPending} onClick={() => toggle.mutate(a)}>
                    {t(a.disabled ? 'settings.users.enable' : 'settings.users.disable')}
                  </button>
                  <button type="button" className="ws-row-btn" aria-label={`${t('settings.users.delete')}: ${a.username}`} onClick={() => setDeleting(a)}>
                    {t('settings.users.delete')}
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="field-error">{error.message}</p>}

      <form className="sync-panel" style={{ maxWidth: 520 }} onSubmit={submit}>
        <div className="form-field">
          <label htmlFor="new-user">{t('auth.login')}</label>
          <input id="new-user" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={login} onChange={(e) => setLogin(e.target.value)} />
          <div className="reminder-field-hint">{t('settings.users.addHint')}</div>
        </div>
        <RoleField id="new-user-role" role={role} onChange={setRole} />
        {add.error && <p className="field-error">{folderExists ? t('settings.users.folderExists') : add.error.message}</p>}
        <div className="form-actions auth-actions">
          <button type="submit" className="btn-primary" disabled={!login.trim() || add.isPending}>
            {t('settings.users.add')}
          </button>
          {folderExists && (
            <button type="button" className="btn-secondary" disabled={add.isPending} onClick={() => add.mutate(true)}>
              {t('settings.users.useFolder')}
            </button>
          )}
        </div>
      </form>
      <PrivateHosts />
      {temporary && <TemporaryPassword {...temporary} onClose={() => setTemporary(null)} />}
      {editing && <EditUser account={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      {deleting && <DeleteUser account={deleting} onClose={() => setDeleting(null)} onDeleted={refresh} />}
    </div>
  );
}
