import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';

/**
 * In-app folder browser (milestone 41, local mode): replaces Electron's
 * native folder picker. Lists subfolders only (`GET /api/fs/dirs`), starting
 * at the home folder or `initialPath`, with Up / Home / drive roots and
 * "New folder here". Shown inline under the folder field rather than as a
 * second modal on top of the New-workspace one.
 */
export default function FolderBrowser({
  initialPath,
  onChoose,
  onCancel,
}: {
  initialPath?: string;
  onChoose: (path: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [current, setCurrent] = useState<string | undefined>(initialPath || undefined);
  const [newName, setNewName] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['fsDirs', current ?? ''],
    queryFn: () => api.listDirs(current),
    retry: false,
  });
  const listing = query.data;

  const createMutation = useMutation({
    mutationFn: ({ parent, name }: { parent: string; name: string }) => api.createDir(parent, name),
    onSuccess: ({ path }) => {
      setNewName(null);
      void queryClient.invalidateQueries({ queryKey: ['fsDirs'] });
      setCurrent(path);
    },
  });

  return (
    <div className="folder-browser" role="group" aria-label={t('folderBrowser.label')}>
      <div className="folder-browser__bar">
        <button
          type="button"
          className="icon-btn"
          title={t('folderBrowser.up')}
          aria-label={t('folderBrowser.up')}
          disabled={!listing?.parent}
          onClick={() => listing?.parent && setCurrent(listing.parent)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 19V5" />
            <path d="m5 12 7-7 7 7" />
          </svg>
        </button>
        <button type="button" className="icon-btn" title={t('folderBrowser.home')} aria-label={t('folderBrowser.home')} onClick={() => setCurrent(listing?.home)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
          </svg>
        </button>
        {listing && listing.roots.length > 1 && (
          <select className="folder-browser__roots" value="" aria-label={t('folderBrowser.drives')} onChange={(e) => e.target.value && setCurrent(e.target.value)}>
            <option value="">{t('folderBrowser.drives')}</option>
            {listing.roots.map((root) => (
              <option key={root} value={root}>
                {root}
              </option>
            ))}
          </select>
        )}
        <code className="folder-browser__path" title={listing?.path}>
          {/* rtl on the box keeps the end of a long path visible; the ltr
              bdi keeps the path's own characters (a leading "/") in order. */}
          <bdi dir="ltr">{listing?.path ?? current ?? '…'}</bdi>
        </code>
      </div>

      <ul className="folder-browser__list">
        {query.isLoading && <li className="folder-browser__note">{t('common.loading')}</li>}
        {query.isError && <li className="field-error">{query.error instanceof api.ApiError ? query.error.message : t('folderBrowser.loadFailed')}</li>}
        {listing && listing.entries.length === 0 && <li className="folder-browser__note">{t('folderBrowser.empty')}</li>}
        {listing?.entries.map((entry) => (
          <li key={entry.path}>
            <button type="button" className="folder-browser__entry" onClick={() => setCurrent(entry.path)} onDoubleClick={() => onChoose(entry.path)}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              </svg>
              {entry.name}
            </button>
          </li>
        ))}
      </ul>

      {newName !== null && listing && (
        <div className="folder-browser__new">
          <input
            type="text"
            value={newName}
            autoFocus
            placeholder={t('folderBrowser.newFolderPlaceholder')}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (newName.trim()) createMutation.mutate({ parent: listing.path, name: newName });
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setNewName(null);
              }
            }}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={!newName.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate({ parent: listing.path, name: newName })}
          >
            {t('folderBrowser.create')}
          </button>
        </div>
      )}
      {createMutation.isError && (
        <div className="field-error">{createMutation.error instanceof api.ApiError ? createMutation.error.message : t('folderBrowser.createFailed')}</div>
      )}

      <div className="folder-browser__actions">
        <button type="button" className="btn-primary" disabled={!listing} onClick={() => listing && onChoose(listing.path)}>
          {t('folderBrowser.useThisFolder')}
        </button>
        <button type="button" className="btn-secondary" disabled={!listing || newName !== null} onClick={() => setNewName('')}>
          {t('folderBrowser.newFolder')}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
