import { workspaceFileUrl } from '../lib/workspaceScope';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { uploadAttachment, type CreateProjectInput, type UpdateProjectInput } from '../api/client';
import { COLOR_PALETTE } from '../lib/colors';
import { useUnsavedChanges } from '../lib/unsavedChanges';
import MarkdownTextarea from './MarkdownTextarea';

export interface ProjectFormInitial {
  name: string;
  description: string;
  group: string;
  color: string;
  archived?: boolean;
  /** Workspace-relative path, e.g. "attachments/projects/foo.png"
   * (milestone 27, PLAN.md "File attachments"). */
  profileImage?: string;
}

/** Create/edit form for a project's name/description/group/color (PLAN.md:
 * "project edit form for description/group/color"). `showArchived` (edit
 * mode only) exposes the archive toggle — new projects are never created
 * archived. `existingGroups` (every group already in use, plus "Default")
 * backs the group field's suggestion list — a free-text combobox, not a
 * fixed dropdown, so typing a brand-new group is just as easy as reusing an
 * existing one; left blank on submit, the server falls back to "Default". */
export default function ProjectForm({
  initial,
  existingGroups = [],
  showArchived = false,
  submitLabel,
  pending = false,
  bare = false,
  onSubmit,
  onCancel,
}: {
  initial?: Partial<ProjectFormInitial>;
  existingGroups?: string[];
  showArchived?: boolean;
  submitLabel: string;
  pending?: boolean;
  /** Skip the `.form-panel` card chrome (background/border/padding) — for
   * when this form is nested inside `Modal`, which already supplies the
   * card. */
  bare?: boolean;
  onSubmit: (values: CreateProjectInput & UpdateProjectInput) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const groupListId = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [group, setGroup] = useState(initial?.group ?? '');
  const [color, setColor] = useState(initial?.color ?? COLOR_PALETTE[0]);
  const [archived, setArchived] = useState(initial?.archived ?? false);
  const [profileImage, setProfileImage] = useState<string | null>(initial?.profileImage ?? null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Feeds the global "warn before navigating away" keyboard-shortcut guard
  // (`useUnsavedChangesGuard`) — this form (always inside a `Modal`, never
  // autosaved) closes on cancel/submit, at which point unmounting clears the
  // flag; while open with anything changed from `initial`, it stays set.
  const initialRef = useRef({
    name: initial?.name ?? '',
    description: initial?.description ?? '',
    group: initial?.group ?? '',
    color: initial?.color ?? COLOR_PALETTE[0],
    archived: initial?.archived ?? false,
    profileImage: initial?.profileImage ?? null,
  });
  useUnsavedChanges(
    JSON.stringify({ name, description, group, color, archived, profileImage }) !== JSON.stringify(initialRef.current),
  );

  async function handleProfileImageChange(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setUploadingImage(true);
    setImageError(null);
    try {
      const { attachment } = await uploadAttachment('projects', file);
      setProfileImage(attachment.path);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(t('projectForm.nameRequired'));
      return;
    }
    setError(null);
    onSubmit({
      name: name.trim(),
      description,
      group,
      color,
      ...(showArchived ? { archived, profileImage } : {}),
      ...(initial ? { base: { ...initialRef.current } } : {}),
    });
  }

  return (
    <form className={bare ? 'form-panel form-panel--bare' : 'form-panel'} onSubmit={handleSubmit}>
      <div className="form-field">
        <label>{t('projectForm.nameLabel')}</label>
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      {error && <div className="field-error">{error}</div>}
      <div className="form-field">
        <label>{t('projectForm.descriptionLabel')}</label>
        <MarkdownTextarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('projectForm.descriptionPlaceholder')} />
      </div>
      <div className="form-field">
        <label>{t('projectForm.groupLabel')}</label>
        <input type="text" list={groupListId} value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t('projectForm.groupPlaceholder')} />
        <datalist id={groupListId}>
          {existingGroups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
      </div>
      <div className="form-field">
        <label>{t('projectForm.colorLabel')}</label>
        <div className="color-swatches">
          {COLOR_PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              className={`color-swatch ${c === color ? 'selected' : ''}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
              aria-label={t('projectForm.chooseColor', { color: c })}
            />
          ))}
          <input
            type="color"
            className={`color-swatch color-swatch-custom ${!COLOR_PALETTE.includes(color) ? 'selected' : ''}`}
            value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : '#000000'}
            onChange={(e) => setColor(e.target.value)}
            title={t('projectForm.customColorTooltip')}
            aria-label={t('projectForm.chooseCustomColor')}
          />
        </div>
      </div>
      {showArchived && (
        <div className="form-field">
          <label>{t('projectForm.profileImageLabel')}</label>
          <div className="profile-image-field">
            {profileImage ? (
              <img className="profile-image-preview" src={workspaceFileUrl(profileImage)} alt="" />
            ) : (
              <span className="profile-image-preview profile-image-preview-empty" style={{ background: color }} />
            )}
            <button type="button" className="btn-secondary" disabled={uploadingImage} onClick={() => imageInputRef.current?.click()}>
              {uploadingImage ? t('attachments.uploading') : t('projectForm.uploadProfileImage')}
            </button>
            {profileImage && (
              <button type="button" className="btn-secondary" onClick={() => setProfileImage(null)}>
                {t('projectForm.removeProfileImage')}
              </button>
            )}
            <input ref={imageInputRef} type="file" accept="image/*" hidden onChange={(e) => handleProfileImageChange(e.target.files)} />
          </div>
          {imageError && <div className="field-error">{imageError}</div>}
        </div>
      )}
      {showArchived && (
        <div className="form-field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" id="archived-toggle" checked={archived} onChange={(e) => setArchived(e.target.checked)} style={{ width: 'auto' }} />
          <label htmlFor="archived-toggle" style={{ textTransform: 'none', fontSize: 12.5, letterSpacing: 0 }}>
            {t('projectForm.archivedLabel')}
          </label>
        </div>
      )}
      <div className="form-actions">
        <button type="submit" className="btn-primary" disabled={pending}>
          {submitLabel}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
