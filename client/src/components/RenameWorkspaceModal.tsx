import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import type { Workspace } from '../types';
import Modal from './Modal';

/** Splits a path at its last separator (either style — the server may be on
 * Windows), keeping the separator so the preview uses the same one. */
function splitPath(fullPath: string): { parent: string; base: string } {
  const i = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
  return i === -1 ? { parent: '', base: fullPath } : { parent: fullPath.slice(0, i + 1), base: fullPath.slice(i + 1) };
}

/**
 * Settings' per-workspace rename: the display name and the folder's own
 * basename (renamed in place, same parent — `PATCH /api/workspaces/:id`).
 * Leaving the folder name unchanged renames the display name only.
 */
export default function RenameWorkspaceModal({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { parent, base } = splitPath(workspace.path);
  const [name, setName] = useState(workspace.name);
  const [folderName, setFolderName] = useState(base);

  const mutation = useMutation({
    mutationFn: () => api.renameWorkspace(workspace.id, { name: name.trim(), folderName: folderName.trim() }),
    onSuccess: () => {
      // The path can feed almost anything (MCP snippet, sync panel, sidebar),
      // same reasoning as a workspace switch: invalidate everything.
      queryClient.invalidateQueries();
      onClose();
    },
  });

  const trimmedFolder = folderName.trim();
  const unchanged = name.trim() === workspace.name && trimmedFolder === base;
  const invalid = name.trim() === '' || trimmedFolder === '';

  return (
    <Modal title={t('settings.workspaces.renameTitle')} onClose={onClose}>
      <form
        className="form-panel form-panel--bare"
        onSubmit={(e) => {
          e.preventDefault();
          if (!invalid && !unchanged && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="form-field">
          <label>{t('settings.workspaces.renameNameLabel')}</label>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <div className="form-field">
          <label>{t('settings.workspaces.renameFolderLabel')}</label>
          <input type="text" value={folderName} onChange={(e) => setFolderName(e.target.value)} spellCheck={false} />
          {trimmedFolder !== base && trimmedFolder !== '' && (
            <div className="reminder-field-hint" style={{ wordBreak: 'break-all' }}>
              {t('settings.workspaces.renameFolderHint', { path: parent + trimmedFolder })}
            </div>
          )}
        </div>
        {trimmedFolder !== base && (
          <div className="reminder-field-hint" style={{ margin: '0 0 16px' }}>
            {t('settings.workspaces.renameMcpNote')}
          </div>
        )}
        {mutation.isError && (
          <div className="field-error">{mutation.error instanceof api.ApiError ? mutation.error.message : t('settings.workspaces.renameFailed')}</div>
        )}
        <div className="form-actions">
          <button type="submit" className="btn-primary" disabled={invalid || unchanged || mutation.isPending}>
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
