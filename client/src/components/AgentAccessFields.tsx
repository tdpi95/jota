import { useTranslation } from 'react-i18next';

import type { AgentAccess, AgentScope } from '../api/client';
import type { Workspace } from '../types';

const SCOPES: AgentScope[] = ['write', 'propose', 'read'];

/** What an assistant may do and where: for a new token and for approving a
 * sign-in (milestones 52-53). `maxScope`: the most it asked for. */
export default function AgentAccessFields({ access, maxScope = 'write', workspaces, onChange }: { access: AgentAccess; maxScope?: AgentScope; workspaces: Workspace[]; onChange: (access: AgentAccess) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <fieldset className="form-field agent-scope">
        <legend>{t('settings.agentAccess.scope.label')}</legend>
        <div className="mcp-scope-options">
          {SCOPES.slice(SCOPES.indexOf(maxScope)).map((value) => (
            <label key={value} className="mcp-scope-option">
              <input type="radio" name="agent-scope" checked={access.scope === value} onChange={() => onChange({ ...access, scope: value })} />
              <span>
                <strong>{t(`settings.agentAccess.scope.${value}`)}</strong> — {t(`settings.agentAccess.scope.${value}Hint`)}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="form-field">
        <label htmlFor="agent-workspace">{t('agents.workspace')}</label>
        <select id="agent-workspace" className="quick-add-select" value={access.workspaceId} onChange={(e) => onChange({ ...access, workspaceId: e.target.value })}>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
      {workspaces.length > 1 && (
        <label className="auth-check">
          <input type="checkbox" checked={access.allWorkspaces} onChange={(e) => onChange({ ...access, allWorkspaces: e.target.checked })} /> {t('agents.allWorkspaces')}
        </label>
      )}
    </>
  );
}
