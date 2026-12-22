import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { closedDrafts, draftKey, putDraft, setConflictAsker, subscribeDrafts, type ConflictQuestion, type FieldConflict } from '../lib/conflicts';
import type { ChecklistItem } from '../types';
import Modal from './Modal';

function asText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((v) => (typeof v === 'object' ? `[${(v as ChecklistItem).done ? 'x' : ' '}] ${(v as ChecklistItem).text}` : String(v))).join('\n');
  }
  if (typeof value === 'boolean') return value ? '✓' : '✗';
  return value === null || value === undefined ? '' : String(value);
}

function Version({ label, value }: { label: string; value: unknown }) {
  const { t } = useTranslation();
  const text = asText(value).trim();
  return (
    <div className="conflict-version">
      <div className="conflict-version-label">{label}</div>
      <pre>{text || <span className="conflict-empty">{t('conflict.empty')}</span>}</pre>
    </div>
  );
}

function Versions({ fields, onlyTheirs = false }: { fields: FieldConflict[]; onlyTheirs?: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {fields.map(({ field, mine, theirs }) => (
        <div key={field} className="conflict-field">
          <div className="conflict-field-name">{t(`conflict.fields.${field}`)}</div>
          <div className="conflict-versions">
            {!onlyTheirs && <Version label={t('conflict.mine')} value={mine} />}
            <Version label={t('conflict.theirs')} value={theirs} />
          </div>
        </div>
      ))}
    </>
  );
}

/** Asked when a form is saved over a field that changed elsewhere since it
 * was opened (milestone 22). Mounted once; `askConflict` opens it. */
export default function ConflictDialog() {
  const { t } = useTranslation();
  const [queue, setQueue] = useState<ConflictQuestion[]>([]);
  useEffect(() => {
    setConflictAsker((question) => setQueue((q) => [...q, question]));
    return () => setConflictAsker(null);
  }, []);
  const question = queue[0];
  if (!question) return null;
  const choose = (keepMine: boolean) => {
    question.answer(keepMine);
    setQueue((q) => q.slice(1));
  };
  // No way out but choosing: closing would drop what was typed.
  return (
    <Modal title={t('conflict.title')} wide>
      <p className="page-sub">{t('conflict.dialogText')}</p>
      <Versions fields={question.fields} />
      <div className="form-actions">
        <button type="button" className="btn-primary" onClick={() => choose(true)}>
          {t('conflict.keepMine')}
        </button>
        <button type="button" className="btn-secondary" onClick={() => choose(false)}>
          {t('conflict.useTheirs')}
        </button>
      </div>
    </Modal>
  );
}

/** The same question above an autosaving editor, which stops saving until
 * it's answered but can still be typed in. */
export function ConflictBanner({ fields, onResolve }: { fields: FieldConflict[] | null; onResolve: (keepMine: boolean) => void }) {
  const { t } = useTranslation();
  if (!fields) return null;
  return (
    <div className="conflict-banner" role="alert">
      <div>{t('conflict.bannerText')}</div>
      <details>
        <summary>{t('conflict.showTheirs')}</summary>
        <Versions fields={fields} onlyTheirs />
      </details>
      <div className="form-actions">
        <button type="button" className="btn-primary" onClick={() => onResolve(true)}>
          {t('conflict.keepMine')}
        </button>
        <button type="button" className="btn-secondary" onClick={() => onResolve(false)}>
          {t('conflict.useTheirs')}
        </button>
      </div>
    </div>
  );
}

/** Text left unsaved on a page that's no longer open. */
export function UnsavedDrafts() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const drafts = useSyncExternalStore(subscribeDrafts, closedDrafts);
  return drafts.map((draft) => (
    <div key={draft.path} className="conflict-banner conflict-banner--draft" role="status">
      <div>{t('conflict.draft', { label: draft.label })}</div>
      <div className="form-actions">
        <button type="button" className="btn-primary" onClick={() => navigate(draft.path)}>
          {t('common.open')}
        </button>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => window.confirm(t('conflict.confirmDiscard')) && putDraft(draftKey(draft.path), null)}
        >
          {t('conflict.discard')}
        </button>
      </div>
    </div>
  ));
}
