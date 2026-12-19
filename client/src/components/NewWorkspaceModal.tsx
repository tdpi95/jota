import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { hasLocalFeatures } from '../lib/desktop';
import { getJotaBridge } from '../lib/jotaBridge';
import FolderBrowser from './FolderBrowser';
import Modal from './Modal';

/** Last path segment, either separator style (the server may be on Windows). */
function baseName(fullPath: string): string {
  const trimmed = fullPath.replace(/[/\\]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
}

/**
 * "New workspace" — a name plus a folder (`POST /api/workspaces`), shared by
 * Settings and the sidebar's `WorkspaceSwitcher`. The folder comes from the
 * native picker (`window.jota.pickFolder()`) when running in Electron, the
 * in-app `FolderBrowser` in local mode (milestone 41), or is typed; a folder that doesn't exist yet is created by the server. Until the
 * user types a name of their own, the name follows the folder's basename —
 * the same default the server applies to a blank name.
 */
export default function NewWorkspaceModal({ onClose, onCreated }: { onClose: () => void; onCreated?: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const bridge = getJotaBridge();
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [folder, setFolder] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const canBrowse = !!bridge || hasLocalFeatures();

  const workspacesQuery = useQuery({ queryKey: ['workspaces'], queryFn: api.listWorkspaces });
  const trimmedFolder = folder.trim();
  // Re-adding an already-registered folder just switches to it server-side
  // (name ignored), so say so up front instead of silently dropping the name.
  const existing = (workspacesQuery.data?.workspaces ?? []).find(
    (w) => trimmedFolder !== '' && w.path.replace(/[/\\]+$/, '') === trimmedFolder.replace(/[/\\]+$/, ''),
  );

  function setFolderAndDefaultName(path: string) {
    setFolder(path);
    if (!nameEdited) setName(baseName(path.trim()));
  }

  async function browse() {
    if (!bridge) {
      setBrowsing((b) => !b);
      return;
    }
    const picked = await bridge.pickFolder();
    if (picked) setFolderAndDefaultName(picked);
  }

  const mutation = useMutation({
    mutationFn: () => api.addWorkspace({ path: trimmedFolder, name: name.trim() || undefined }),
    onSuccess: () => {
      // Adding also activates it, which changes everything on screen.
      queryClient.invalidateQueries();
      onCreated?.();
      onClose();
    },
  });

  return (
    <Modal title={t('newWorkspace.title')} onClose={onClose}>
      <form
        className="form-panel form-panel--bare"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmedFolder && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="form-field">
          <label>{t('newWorkspace.nameLabel')}</label>
          <input
            type="text"
            value={existing ? existing.name : name}
            disabled={!!existing}
            placeholder={t('newWorkspace.namePlaceholder')}
            onChange={(e) => {
              setName(e.target.value);
              setNameEdited(e.target.value.trim() !== '');
            }}
            autoFocus
          />
        </div>
        <div className="form-field">
          <label>{t('newWorkspace.folderLabel')}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              style={{ flex: 1, minWidth: 0 }}
              value={folder}
              placeholder={t('newWorkspace.folderPlaceholder')}
              spellCheck={false}
              onChange={(e) => setFolderAndDefaultName(e.target.value)}
            />
            {canBrowse && (
              <button type="button" className="btn-secondary" onClick={browse} aria-expanded={bridge ? undefined : browsing}>
                {t('newWorkspace.browse')}
              </button>
            )}
          </div>
          {browsing && (
            <FolderBrowser
              initialPath={trimmedFolder}
              onChoose={(path) => {
                setFolderAndDefaultName(path);
                setBrowsing(false);
              }}
              onCancel={() => setBrowsing(false)}
            />
          )}
          <div className="reminder-field-hint">
            {existing ? t('newWorkspace.alreadyRegistered', { name: existing.name }) : t('newWorkspace.folderHint')}
          </div>
        </div>
        {mutation.isError && (
          <div className="field-error">{mutation.error instanceof api.ApiError ? mutation.error.message : t('newWorkspace.failed')}</div>
        )}
        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={trimmedFolder === '' || mutation.isPending}>
            {existing ? t('common.open') : t('newWorkspace.create')}
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
