import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { formatTimestamp } from '../lib/date';
import AgentAccessFields from './AgentAccessFields';
import AgentPrivacySettings from './AgentPrivacySettings';
import Modal from './Modal';

function Snippet({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mcp-snippet">
      <div className="mcp-snippet-head">
        <span>{label}</span>
        <button type="button" className="ws-row-btn" aria-label={`${t('settings.agentAccess.copy')}: ${label}`} onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}>
          {copied ? t('settings.agentAccess.copied') : t('settings.agentAccess.copy')}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

/** The new token, shown this once, ready to paste. */
function NewToken({ url, name, token, onClose }: { url: string; name: string; token: string; onClose: () => void }) {
  const { t } = useTranslation();
  const header = `Bearer ${token}`;
  return (
    <Modal title={t('agents.newToken.title', { name })} onClose={onClose}>
      <p>{t('agents.newToken.intro')}</p>
      <Snippet label={t('agents.newToken.token')} text={token} />
      <Snippet label="Claude Code" text={`claude mcp add --transport http jota ${url} --header "Authorization: ${header}"`} />
      <Snippet label="Codex — ~/.codex/config.toml" text={`[mcp_servers.jota]\nurl = "${url}"\nhttp_headers = { Authorization = "${header}" }`} />
      <Snippet label={t('agents.newToken.json')} text={JSON.stringify({ mcpServers: { jota: { url, headers: { Authorization: header } } } }, null, 2)} />
      <div className="form-actions auth-actions">
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </Modal>
  );
}

function CreateToken({ onCreated }: { onCreated: (name: string, token: string) => void }) {
  const { t } = useTranslation();
  const workspacesQuery = useQuery({ queryKey: ['workspaces'], queryFn: api.listWorkspaces });
  const activeQuery = useQuery({ queryKey: ['workspaces', 'active'], queryFn: api.getActiveWorkspace });
  const workspaces = workspacesQuery.data?.workspaces ?? [];
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<api.AgentAccess | null>(null);
  const first = activeQuery.data?.workspace?.id ?? workspaces[0]?.id;
  const access = chosen ?? (first ? { scope: 'write' as const, workspaceId: first, allWorkspaces: false } : null);
  const create = useMutation({
    mutationFn: (input: { name: string } & api.AgentAccess) => api.createAgentToken(input),
    onSuccess: (result) => {
      setName('');
      setChosen(null);
      onCreated(result.agent.name, result.token);
    },
  });
  if (!access) return <p className="empty-note">{t('agents.noWorkspace')}</p>;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim() && access && !create.isPending) create.mutate({ name: name.trim(), ...access });
  }
  return (
    <form className="sync-panel" style={{ maxWidth: 520 }} onSubmit={submit}>
      <div className="form-field">
        <label htmlFor="agent-name">{t('agents.name')}</label>
        <input id="agent-name" type="text" autoComplete="off" maxLength={60} placeholder="Claude Code" value={name} onChange={(e) => setName(e.target.value)} />
        <div className="reminder-field-hint">{t('agents.nameHint')}</div>
      </div>
      <AgentAccessFields access={access} workspaces={workspaces} onChange={setChosen} />
      {create.error && <p className="field-error">{create.error.message}</p>}
      <div className="form-actions auth-actions">
        <button type="submit" className="btn-primary" disabled={!name.trim() || create.isPending}>
          {t('agents.create')}
        </button>
      </div>
    </form>
  );
}

/** Settings → Agent access on a server (milestones 52-53). Local mode has
 * its own section: there the assistant starts jota's MCP server itself. */
export default function RemoteAgentSettings({ hasWorkspace }: { hasWorkspace: boolean }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const agentsQuery = useQuery({ queryKey: ['agents'], queryFn: api.listAgents });
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['agents'] });
  const revoke = useMutation({ mutationFn: api.revokeAgent, onSettled: refresh });
  const url = agentsQuery.data?.url ?? `${window.location.origin}/mcp`;
  const agents = agentsQuery.data?.agents ?? [];
  const error = revoke.error ?? agentsQuery.error;

  return (
    <div className="settings-section">
      <div className="section-title">{t('settings.agentAccess.sectionTitle')}</div>
      <p className="mcp-intro">{t('agents.intro')}</p>

      <Snippet label={t('agents.address')} text={url} />
      <p className="mcp-intro">{t('agents.addressHint')}</p>

      <h3 className="settings-subtitle">{t('agents.connected')}</h3>
      {agentsQuery.isSuccess && agents.length === 0 && <p className="empty-note">{t('agents.none')}</p>}
      <ul className="calendar-feed-list users-list">
        {agents.map((a) => (
          <li className="calendar-feed-row" key={a.id}>
            <div className="calendar-feed-info">
              <strong>{a.name}</strong>
              <span className="empty-note">
                {[
                  a.kind === 'token' ? t('agents.kindToken') : t('agents.kindSignIn', { host: a.redirectHost }),
                  t(`settings.agentAccess.scope.${a.scope}`),
                  a.workspace === null ? t('agents.workspaceGone') : t(a.allWorkspaces ? 'agents.workspacePlus' : 'agents.workspaceOnly', { name: a.workspace }),
                  a.lastUsedAt ? t('agents.lastUsed', { time: formatTimestamp(a.lastUsedAt) }) : t('agents.neverUsed'),
                ].join(' · ')}
              </span>
            </div>
            <div className="users-actions">
              <button
                type="button"
                className="ws-row-btn"
                aria-label={`${t('agents.revoke')}: ${a.name}`}
                disabled={revoke.isPending}
                onClick={() => window.confirm(t('agents.confirmRevoke', { name: a.name })) && revoke.mutate(a.id)}
              >
                {t('agents.revoke')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="field-error">{error.message}</p>}

      <h3 className="settings-subtitle">{t('agents.createTitle')}</h3>
      <p className="mcp-intro">{t('agents.createIntro')}</p>
      <CreateToken
        onCreated={(name, token) => {
          setCreated({ name, token });
          refresh();
        }}
      />
      {hasWorkspace && <AgentPrivacySettings />}
      {created && <NewToken url={url} {...created} onClose={() => setCreated(null)} />}
    </div>
  );
}
