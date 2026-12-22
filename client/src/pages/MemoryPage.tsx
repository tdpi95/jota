import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';

import * as api from '../api/client';
import DateInput from '../components/DateInput';
import TagInput from '../components/TagInput';
import { formatTimestamp } from '../lib/date';
import { MEMORY_TYPES, type MemoryListItem, type MemoryType } from '../types';

/**
 * `/memory` (milestone 44, PLAN.md "Memory") — what AI assistants remember
 * about the user, one `memory/<slug>.md` per fact. Grouped by type; each
 * memory shows who wrote it (`source`) and whether recall still returns it
 * (superseded and expired ones are hidden behind "Show history"). Proposals
 * from a `propose`-scope assistant wait in the inbox at the top until
 * approved. The page sees everything, #private included: privacy only
 * filters what agents get over MCP.
 */
export default function MemoryPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const location = useLocation();
  const highlight = new URLSearchParams(location.search).get('m');

  const { data, isLoading, isError, error } = useQuery({ queryKey: ['memory'], queryFn: api.listMemories });
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<MemoryType | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['memory'] });
  const deleteMutation = useMutation({ mutationFn: api.deleteMemory, onSuccess: invalidate });
  const approveMutation = useMutation({ mutationFn: api.approveMemory, onSuccess: invalidate });
  const rejectMutation = useMutation({ mutationFn: api.rejectMemory, onSuccess: invalidate });

  const memories = data?.memories ?? [];
  const bySlug = new Map(memories.map((m) => [m.slug, m]));

  // A search result (`/memory?m=<slug>`) scrolls to its memory, history included.
  useEffect(() => {
    if (!highlight || !data) return;
    if (bySlug.get(highlight)?.recallable === false) setShowHistory(true);
    const timer = setTimeout(() => document.getElementById(`memory-${highlight}`)?.scrollIntoView({ block: 'center' }), 50);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, data]);

  if (isLoading) return <p className="page-sub">{t('memory.loading')}</p>;
  if (isError) return <p className="field-error">{(error as Error).message}</p>;

  const pending = memories.filter((m) => m.status === 'pending');
  const active = memories.filter((m) => m.status === 'active');
  const historyCount = active.filter((m) => !m.recallable).length;
  const sources = [...new Set(active.map((m) => m.source))].sort();
  const q = query.trim().toLowerCase();
  const visible = active
    .filter((m) => showHistory || m.recallable)
    .filter((m) => !typeFilter || m.type === typeFilter)
    .filter((m) => !sourceFilter || m.source === sourceFilter)
    .filter((m) => q === '' || `${m.description} ${m.body} ${m.tags.join(' ')}`.toLowerCase().includes(q));
  const recallableCount = active.filter((m) => m.recallable).length;

  const mutationError = [deleteMutation, approveMutation, rejectMutation].find((m) => m.isError)?.error as Error | undefined;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('memory.title')}</h1>
          <div className="page-sub">{t('memory.count', { count: recallableCount })}</div>
        </div>
        <button className="page-action" onClick={() => setAdding(true)} disabled={adding}>
          {t('memory.add')}
        </button>
      </div>
      <p className="memory-intro">{t('memory.intro')}</p>

      {adding && (
        <MemoryForm
          onCancel={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            invalidate();
          }}
        />
      )}

      {mutationError && <div className="field-error">{mutationError.message}</div>}

      {pending.length > 0 && (
        <div className="memory-inbox">
          <div className="section-title">{t('memory.inbox.title', { count: pending.length })}</div>
          <p className="memory-intro">{t('memory.inbox.intro')}</p>
          {pending.map((m) =>
            editing === m.slug ? (
              <MemoryForm
                key={m.slug}
                memory={m}
                approveOnSave
                onCancel={() => setEditing(null)}
                onSaved={() => {
                  setEditing(null);
                  invalidate();
                }}
              />
            ) : (
              <div className="memory-card memory-card-pending" id={`memory-${m.slug}`} key={m.slug}>
                <div className="memory-proposal-kind">
                  {m.proposal === 'forget'
                    ? t('memory.inbox.forget', { description: bySlug.get(m.supersedes ?? '')?.description ?? m.supersedes })
                    : m.supersedes
                      ? t('memory.inbox.replaces', { description: bySlug.get(m.supersedes)?.description ?? m.supersedes })
                      : t('memory.inbox.new')}
                </div>
                {m.proposal !== 'forget' && <MemoryBody memory={m} />}
                <MemoryMeta memory={m} />
                <div className="form-actions">
                  <button className="btn-primary" onClick={() => approveMutation.mutate(m.slug)} disabled={approveMutation.isPending}>
                    {t('memory.inbox.approve')}
                  </button>
                  {m.proposal !== 'forget' && (
                    <button className="btn-secondary" onClick={() => setEditing(m.slug)}>
                      {t('memory.inbox.edit')}
                    </button>
                  )}
                  <button className="btn-danger" onClick={() => rejectMutation.mutate(m.slug)} disabled={rejectMutation.isPending}>
                    {t('memory.inbox.reject')}
                  </button>
                </div>
              </div>
            ),
          )}
        </div>
      )}

      <div className="projects-filters">
        <input className="notes-search-input" type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('memory.searchPlaceholder')} />
        <div className="tag-filter-row">
          {MEMORY_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className={`tag-pill tag-pill-filter ${typeFilter === type ? 'active' : ''}`}
              onClick={() => setTypeFilter(typeFilter === type ? null : type)}
            >
              {t(`memory.type.${type}`)}
            </button>
          ))}
          {sources.length > 1 &&
            sources.map((source) => (
              <button
                key={source}
                type="button"
                className={`tag-pill tag-pill-filter memory-source-filter ${sourceFilter === source ? 'active' : ''}`}
                onClick={() => setSourceFilter(sourceFilter === source ? null : source)}
              >
                {source === 'user' ? t('memory.sourceYou') : source}
              </button>
            ))}
          {historyCount > 0 && (
            <label className="memory-history-toggle">
              <input type="checkbox" checked={showHistory} onChange={(e) => setShowHistory(e.target.checked)} />
              {t('memory.showHistory', { count: historyCount })}
            </label>
          )}
        </div>
      </div>

      {MEMORY_TYPES.map((type) => {
        const group = visible.filter((m) => m.type === type);
        if (group.length === 0) return null;
        return (
          <div className="memory-group" key={type}>
            <div className="section-title">
              {t(`memory.type.${type}`)} <span className="memory-group-hint">{t(`memory.typeHint.${type}`)}</span>
            </div>
            {group.map((m) =>
              editing === m.slug ? (
                <MemoryForm
                  key={m.slug}
                  memory={m}
                  onCancel={() => setEditing(null)}
                  onSaved={() => {
                    setEditing(null);
                    invalidate();
                  }}
                />
              ) : (
                <div
                  className={`memory-card ${m.recallable ? '' : 'memory-card-history'} ${highlight === m.slug ? 'memory-card-highlight' : ''}`}
                  id={`memory-${m.slug}`}
                  key={m.slug}
                >
                  <MemoryBody memory={m} />
                  <MemoryMeta memory={m} replacedBy={m.supersededBy ? bySlug.get(m.supersededBy)?.description ?? m.supersededBy : null} />
                  <div className="memory-card-actions">
                    <button className="ws-row-btn" onClick={() => setEditing(m.slug)}>
                      {t('memory.edit')}
                    </button>
                    <button
                      className="ws-row-btn"
                      onClick={() => {
                        if (window.confirm(t('memory.confirmDelete', { description: m.description }))) deleteMutation.mutate(m.slug);
                      }}
                    >
                      {t('memory.delete')}
                    </button>
                  </div>
                </div>
              ),
            )}
          </div>
        );
      })}
      {visible.length === 0 && <div className="empty-note">{active.length === 0 ? t('memory.empty') : t('memory.noMatches')}</div>}
    </div>
  );
}

function MemoryBody({ memory }: { memory: MemoryListItem }) {
  return (
    <>
      <div className="memory-description">{memory.description}</div>
      {memory.body.trim() && <div className="memory-body">{memory.body.trim()}</div>}
    </>
  );
}

function MemoryMeta({ memory, replacedBy }: { memory: MemoryListItem; replacedBy?: string | null }) {
  const { t } = useTranslation();
  return (
    <div className="memory-meta">
      <span className={`memory-source ${memory.source === 'user' ? 'memory-source-user' : ''}`}>
        {memory.source === 'user' ? t('memory.sourceYou') : memory.source}
      </span>
      <span>{formatTimestamp(memory.updated)}</span>
      {memory.tags.map((tag) => (
        <span className="tag-pill" key={tag}>
          {tag}
        </span>
      ))}
      {memory.validUntil && (
        <span className={memory.expired ? 'memory-flag' : ''}>
          {memory.expired ? t('memory.expired', { date: memory.validUntil }) : t('memory.validUntil', { date: memory.validUntil })}
        </span>
      )}
      {replacedBy && <span className="memory-flag">{t('memory.replacedBy', { description: replacedBy })}</span>}
    </div>
  );
}

/** Add (no `memory`), edit, or edit-then-approve (`approveOnSave`) a memory. */
function MemoryForm({
  memory,
  approveOnSave = false,
  onCancel,
  onSaved,
}: {
  memory?: MemoryListItem;
  approveOnSave?: boolean;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [type, setType] = useState<MemoryType>(memory?.type ?? 'fact');
  const [description, setDescription] = useState(memory?.description ?? '');
  const [body, setBody] = useState(memory?.body ?? '');
  const [tags, setTags] = useState<string[]>(memory?.tags ?? []);
  const [validUntil, setValidUntil] = useState<string | null>(memory?.validUntil ?? null);
  const [base] = useState(() => memory && { type: memory.type, description: memory.description, body: memory.body, tags: memory.tags, validUntil: memory.validUntil });
  const [related, setRelated] = useState<MemoryListItem[] | null>(null);

  const save = useMutation({
    mutationFn: async (force: boolean) => {
      const input = { type, description, body, tags, validUntil };
      if (memory) {
        await api.updateMemory(memory.slug, { ...input, base });
        if (approveOnSave) await api.approveMemory(memory.slug);
        return true;
      }
      const result = await api.createMemory({ ...input, force });
      if (result.related) {
        setRelated(result.related);
        return false;
      }
      return true;
    },
    onSuccess: (saved) => saved && onSaved(),
  });

  return (
    <form
      className="form-panel memory-form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(false);
      }}
    >
      <div className="form-field">
        <label>{t('memory.form.type')}</label>
        <select className="quick-add-select" value={type} onChange={(e) => setType(e.target.value as MemoryType)}>
          {MEMORY_TYPES.map((value) => (
            <option key={value} value={value}>
              {t(`memory.type.${value}`)} — {t(`memory.typeHint.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-field">
        <label>{t('memory.form.description')}</label>
        <input type="text" value={description} maxLength={200} autoFocus onChange={(e) => {
            setDescription(e.target.value);
            setRelated(null);
          }} placeholder={t('memory.form.descriptionPlaceholder')} />
      </div>
      <div className="form-field">
        <label>{t('memory.form.body')}</label>
        <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('memory.form.bodyPlaceholder')} />
      </div>
      <div className="form-field">
        <label>{t('memory.form.tags')}</label>
        <TagInput value={tags} onChange={setTags} />
        <div className="memory-form-hint">{t('memory.form.privateHint')}</div>
      </div>
      <div className="form-field">
        <label>{t('memory.form.validUntil')}</label>
        <DateInput value={validUntil} onChange={setValidUntil} pickerLabel={t('memory.form.validUntil')} />
      </div>
      {related && (
        <div className="field-warning">
          <div>{t('memory.form.related')}</div>
          <ul>
            {related.map((m) => (
              <li key={m.slug}>{m.description}</li>
            ))}
          </ul>
        </div>
      )}
      {save.isError && <div className="field-error">{(save.error as Error).message}</div>}
      <div className="form-actions">
        {related ? (
          <button type="button" className="btn-primary" onClick={() => save.mutate(true)} disabled={save.isPending}>
            {t('memory.form.saveAnyway')}
          </button>
        ) : (
          <button type="submit" className="btn-primary" disabled={save.isPending || description.trim() === ''}>
            {approveOnSave ? t('memory.form.saveApprove') : t('memory.form.save')}
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={onCancel}>
          {t('memory.form.cancel')}
        </button>
      </div>
    </form>
  );
}
