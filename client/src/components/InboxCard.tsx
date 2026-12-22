import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import * as api from '../api/client';
import { lastActivity } from '../lib/projects';
import { INBOX_SLUG, type ProjectSummary, type Task } from '../types';

/** How many captures the card lists before "N more" (the rest are in the
 * Inbox project). */
const SHOWN = 8;

/**
 * The Dashboard's inbox card (milestone 47): captures waiting to be sorted
 * (from the quick-add, the Telegram bot or an assistant), each with a
 * project picker that moves it there in one click, and a box to complete
 * it. Hidden while the inbox is empty. Sorting by an assistant ("sort my
 * inbox") goes through MCP `move_task` and shows up in the activity line.
 */
export default function InboxCard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const inboxQuery = useQuery({ queryKey: ['inbox'], queryFn: api.getInbox });
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const [error, setError] = useState<string | null>(null);

  function invalidate(...slugs: string[]) {
    for (const key of [['inbox'], ['habits'], ['tasks', 'open'], ['projects'], ['calendar'], ['today'], ['wikilinks'], ['activity']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
    for (const slug of slugs) queryClient.invalidateQueries({ queryKey: ['project', slug] });
  }

  const moveMutation = useMutation({
    mutationFn: ({ taskId, toProject }: { taskId: string; toProject: string }) => api.moveTask(INBOX_SLUG, taskId, toProject),
    onSuccess: (_data, { toProject }) => {
      setError(null);
      invalidate(INBOX_SLUG, toProject);
    },
    onError: (err: Error) => setError(err.message),
  });
  const doneMutation = useMutation({
    mutationFn: (taskId: string) => api.updateTask(INBOX_SLUG, taskId, { status: 'done' }),
    onSuccess: () => {
      setError(null);
      invalidate(INBOX_SLUG);
    },
    onError: (err: Error) => setError(err.message),
  });

  const inbox = inboxQuery.data;
  if (!inbox || inbox.count === 0) return null;

  const targets = (projectsQuery.data?.projects ?? [])
    .filter((p) => !p.frontmatter.archived && p.slug !== INBOX_SLUG)
    .sort((a, b) => lastActivity(b) - lastActivity(a));
  const pending = moveMutation.isPending || doneMutation.isPending;
  const shown = inbox.tasks.slice(0, SHOWN);

  return (
    <section className="dashboard-section daily-plan-card inbox-card" aria-labelledby="inbox-card-title">
      <div className="daily-plan-header">
        <h2 className="bucket-title daily-plan-title" id="inbox-card-title">
          {inbox.name} <span className="inbox-card-count">{t('inbox.waiting', { count: inbox.count })}</span>
        </h2>
        <Link className="daily-plan-edit" to={`/projects/${INBOX_SLUG}`}>
          {t('inbox.open')}
        </Link>
      </div>
      <ul className="inbox-list">
        {shown.map((task) => (
          <InboxRow
            key={task.id}
            task={task}
            targets={targets}
            disabled={pending}
            onMove={(toProject) => moveMutation.mutate({ taskId: task.id, toProject })}
            onDone={() => doneMutation.mutate(task.id)}
          />
        ))}
      </ul>
      {inbox.count > SHOWN && (
        <Link className="inbox-card-more" to={`/projects/${INBOX_SLUG}`}>
          {t('inbox.more', { count: inbox.count - SHOWN })}
        </Link>
      )}
      {error && <p className="field-error">{error}</p>}
      <p className="daily-plan-hint">{t('inbox.hint')}</p>
    </section>
  );
}

function InboxRow({
  task,
  targets,
  disabled,
  onMove,
  onDone,
}: {
  task: Task;
  targets: ProjectSummary[];
  disabled: boolean;
  onMove: (toProject: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const hasAttachment = /\]\(<?\.\.\/attachments\//.test(task.description ?? '');
  return (
    <li className="inbox-row">
      <button
        type="button"
        className="wikilink-check st-todo"
        role="checkbox"
        aria-checked={false}
        aria-label={t('links.markDone')}
        title={t('links.markDone')}
        disabled={disabled}
        onClick={onDone}
      />
      <Link className="inbox-row-text" to={`/projects/${INBOX_SLUG}`} state={{ highlightTaskId: task.id }}>
        {task.text}
      </Link>
      {(task.description || task.checklist.length > 0) && (
        <span className="inbox-row-more" title={t('inbox.hasDetails')} aria-label={t('inbox.hasDetails')}>
          {hasAttachment ? '📎' : '…'}
        </span>
      )}
      <select
        className="inbox-row-move"
        aria-label={t('inbox.moveTo', { task: task.text })}
        value=""
        disabled={disabled || targets.length === 0}
        onChange={(e) => e.target.value && onMove(e.target.value)}
      >
        <option value="">{t('inbox.movePlaceholder')}</option>
        {targets.map((p) => (
          <option key={p.slug} value={p.slug}>
            {p.frontmatter.name}
          </option>
        ))}
      </select>
    </li>
  );
}
