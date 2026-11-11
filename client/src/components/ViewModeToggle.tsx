import type { ReactNode } from 'react';

import { VIEW_MODE_SHORTCUT_LABELS } from '../lib/useViewModeShortcuts';

export type ViewMode = 'edit' | 'preview';

// Pencil (edit) / eye (preview, same path HistoryPanel's "view diff" button
// already uses) — icon-only, so the button still carries its label via
// `title`/`aria-label` rather than visible text.
export const VIEW_MODE_ICONS: Record<ViewMode, ReactNode> = {
  edit: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  ),
  preview: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
};

/**
 * One button for the body's Edit ↔ Preview switch (journal day, note body):
 * it shows the icon of the mode a click switches *to* (pencil while
 * previewing, eye while editing), and its tooltip names that mode plus its
 * keyboard shortcut. `labels` are the page's own i18n strings.
 */
export default function ViewModeToggle({
  mode,
  onChange,
  labels,
}: {
  mode: ViewMode;
  onChange: (next: ViewMode) => void;
  labels: Record<ViewMode, string>;
}) {
  const next: ViewMode = mode === 'edit' ? 'preview' : 'edit';
  return (
    <div className="note-view-toggle">
      <button
        type="button"
        title={`${labels[next]} (${VIEW_MODE_SHORTCUT_LABELS[next]})`}
        aria-label={labels[next]}
        className="ws-row-btn note-view-toggle-btn"
        onClick={() => onChange(next)}
      >
        {VIEW_MODE_ICONS[next]}
      </button>
    </div>
  );
}
