import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { isServerMode } from '../lib/auth';
import NewWorkspaceModal from './NewWorkspaceModal';

/**
 * Sidebar workspace control (PLAN.md "Frontend" — `AppShell`'s
 * `WorkspaceSwitcher`): the active workspace's name, a dropdown listing
 * every registered workspace to switch among, and "+ Open folder" to
 * register a new one through `NewWorkspaceModal` (typed path, or the in-app
 * folder browser in local mode).
 *
 * A workspace switch (or add, which also activates) can change literally
 * everything on screen — every project/task/journal/calendar query is
 * scoped to "the active workspace" — so those mutations invalidate the
 * *entire* query cache rather than picking specific keys, unlike every
 * other mutation in this app.
 */
export default function WorkspaceSwitcher() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  const activeQuery = useQuery({ queryKey: ['workspace', 'active'], queryFn: api.getActiveWorkspace });
  const listQuery = useQuery({ queryKey: ['workspaces'], queryFn: api.listWorkspaces, enabled: open || activeQuery.data?.workspace === null });
  // A new account has no workspace yet, and nothing works without one.
  const isNewAccount = isServerMode() && listQuery.data?.workspaces.length === 0;
  useEffect(() => {
    if (isNewAccount) setCreating(true);
  }, [isNewAccount]);

  const active = activeQuery.data?.workspace ?? null;
  const workspaces = listQuery.data?.workspaces ?? [];

  const openMutation = useMutation({
    mutationFn: (id: string) => api.openWorkspace(id),
    onSuccess: () => {
      queryClient.invalidateQueries();
      setOpen(false);
    },
  });

  return (
    <div className="ws-switcher">
      <button className="ws-button" onClick={() => setOpen((v) => !v)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
        </svg>
        <span className="name">{active ? active.name : t('workspaceSwitcher.noWorkspaceOpen')}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="ws-dropdown">
          {listQuery.isLoading && <div className="picker-empty">{t('workspaceSwitcher.loading')}</div>}
          {!listQuery.isLoading && workspaces.length === 0 && <div className="picker-empty">{t('workspaceSwitcher.empty')}</div>}
          {workspaces.map((ws) => (
            <button className="ws-item" key={ws.id} onClick={() => ws.id !== active?.id && openMutation.mutate(ws.id)}>
              <span>{ws.name}</span>
              <span className="path">{ws.path}</span>
              {ws.id === active?.id && (
                <svg className="ws-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 13l4 4L19 7" />
                </svg>
              )}
            </button>
          ))}
          <div className="ws-open-new">
            <button
              className="ws-add-btn"
              style={{ width: '100%' }}
              onClick={() => {
                setOpen(false);
                setCreating(true);
              }}
            >
              {t('workspaceSwitcher.newWorkspace')}
            </button>
          </div>
        </div>
      )}
      {creating && <NewWorkspaceModal onClose={() => setCreating(false)} />}
    </div>
  );
}
