import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { getAuth } from '../lib/auth';
import type { Workspace } from '../types';
import AgentAccessFields from './AgentAccessFields';
import { AuthCard } from './AuthScreen';

/** `/oauth/authorize` (milestone 53): an assistant wants in, and the
 * signed-in person decides. Shown instead of the app. */
export default function AgentConsent() {
  const { t } = useTranslation();
  const [params] = useState(() => Object.fromEntries(new URLSearchParams(window.location.search)));
  const [request, setRequest] = useState<api.AgentRequest | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [access, setAccess] = useState<api.AgentAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    Promise.all([api.checkAgentRequest(params), api.listWorkspaces(), api.getActiveWorkspace()]).then(
      ([asked, { workspaces: all }, { workspace: active }]) => {
        if (!current) return;
        setRequest(asked);
        setWorkspaces(all);
        const first = all.find((w) => w.id === active?.id) ?? all[0];
        if (first) setAccess({ scope: asked.maxScope, workspaceId: first.id, allWorkspaces: false });
      },
      (err: Error) => current && setError(err.message),
    );
    return () => {
      current = false;
    };
  }, [params]);

  if (!request) return <AuthCard title={error ? t('agents.consent.failed') : t('agents.consent.loading')} intro={error ?? ''} />;

  const cancel = (
    <button type="button" className="btn-secondary" onClick={() => window.location.assign(request.cancelUrl)}>
      {t('agents.consent.cancel')}
    </button>
  );
  if (request.problem || !access) {
    return (
      <AuthCard title={t('agents.consent.failed')} intro={request.problem ?? t('agents.consent.noWorkspace')}>
        <div className="form-actions auth-actions">{cancel}</div>
      </AuthCard>
    );
  }

  function approve() {
    if (busy || !access) return;
    setBusy(true);
    setError(null);
    api.approveAgentRequest(params, access).then(
      ({ redirectTo }) => window.location.assign(redirectTo),
      (err: Error) => {
        setError(err.message);
        setBusy(false);
      },
    );
  }

  return (
    <AuthCard title={t('agents.consent.title', { name: request.name })} intro={t('agents.consent.account', { name: getAuth()?.account?.username })} wide>
      <p className="consent-destination">
        {t(request.local ? 'agents.consent.returnsLocal' : 'agents.consent.returns')} <strong>{request.redirectHost}</strong>
      </p>
      <p className="empty-note">
        {request.verifiedHost ? t('agents.consent.verified', { host: request.verifiedHost }) : t('agents.consent.unverified')} {t('agents.consent.onlyIfYou')}
      </p>
      <AgentAccessFields access={access} maxScope={request.maxScope} workspaces={workspaces} onChange={setAccess} />
      <p className="empty-note">{t('agents.privateNote')}</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="form-actions auth-actions">
        <button type="button" className="btn-primary" disabled={busy} onClick={approve}>
          {t('agents.consent.allow')}
        </button>
        {cancel}
      </div>
    </AuthCard>
  );
}
