import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';

/**
 * Settings → Agent access → "Hidden from agents" (milestone 44, PLAN.md
 * "Memory" → Privacy): projects no assistant sees over MCP, on top of the
 * `#private` tag. Stored per install in the workspace's registry entry.
 */
export default function AgentPrivacySettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const privacyQuery = useQuery({ queryKey: ['mcp-privacy'], queryFn: api.getMcpPrivacy });
  const save = useMutation({
    mutationFn: api.setMcpPrivacy,
    onSuccess: (data) => queryClient.setQueryData(['mcp-privacy'], data),
  });

  const excluded = new Set(privacyQuery.data?.excludedProjects ?? []);
  const projects = (projectsQuery.data?.projects ?? []).filter((p) => !p.frontmatter.archived || excluded.has(p.slug));

  function toggle(slug: string, hidden: boolean) {
    const next = new Set(excluded);
    if (hidden) next.add(slug);
    else next.delete(slug);
    save.mutate([...next]);
  }

  return (
    <div className="agent-privacy">
      <div className="agent-privacy-title">{t('settings.agentAccess.privacy.title')}</div>
      <p className="empty-note">{t('settings.agentAccess.privacy.intro')}</p>
      {projects.length === 0 ? (
        <p className="empty-note">{t('settings.agentAccess.privacy.noProjects')}</p>
      ) : (
        <div className="agent-privacy-list">
          {projects.map((p) => (
            <label key={p.slug} className="agent-privacy-row">
              <input
                type="checkbox"
                checked={excluded.has(p.slug)}
                disabled={!privacyQuery.data || save.isPending}
                onChange={(e) => toggle(p.slug, e.target.checked)}
              />
              <span className="project-dot" style={{ background: p.frontmatter.color }} />
              {p.frontmatter.name}
            </label>
          ))}
        </div>
      )}
      {save.isError && <div className="field-error">{(save.error as Error).message}</div>}
    </div>
  );
}
