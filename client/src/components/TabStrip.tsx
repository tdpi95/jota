import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import * as api from '../api/client';
import { formatDueShort } from '../lib/date';
import { altShortcutLabel } from '../lib/shortcuts';
import { useTabs } from '../lib/tabs';
import type { Tab } from '../types';
import { NAV_ICONS } from './navIcons';

interface TabInfo {
  label: string;
  icon: string;
  /** A project tab's color dot. */
  color?: string;
}

/** What a tab shows for its path — a project's name, a note's title, a
 * journal date — read from the same React Query caches the pages themselves
 * fill, so there's no extra fetch of its own beyond the two list queries
 * (shared with the Dashboard and the Projects/Notes pages). */
function useTabInfo(path: string): TabInfo {
  const { t, i18n } = useTranslation();
  const language = i18n.language === 'vi' ? 'vi' : 'en';
  const segments = path.split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  const [section, first, second] = segments;
  const projectsQuery = useQuery({ queryKey: ['projects'], queryFn: api.listProjects, enabled: section === 'projects' && !!first });
  const notesQuery = useQuery({ queryKey: ['notes'], queryFn: () => api.listNotes(), enabled: section === 'notes' && !!first && first !== 'new' });

  switch (section) {
    case 'projects': {
      if (!first) return { label: t('appShell.nav.projects'), icon: 'projects' };
      const project = projectsQuery.data?.projects.find((p) => p.slug === first);
      return { label: project?.frontmatter.name ?? first, icon: 'projects', color: project?.frontmatter.color };
    }
    case 'notes': {
      if (!first) return { label: t('appShell.nav.notes'), icon: 'notes' };
      if (first === 'new') return { label: t('tabs.newNote'), icon: 'notes' };
      return { label: notesQuery.data?.notes.find((n) => n.slug === first)?.title ?? first, icon: 'notes' };
    }
    case 'journal': {
      if (!second) return { label: first ?? t('appShell.nav.journal'), icon: 'journal' };
      const thisYear = String(new Date().getFullYear());
      return { label: first === thisYear ? formatDueShort(second, language) : `${formatDueShort(second, language)}, ${first}`, icon: 'journal' };
    }
    case 'calendar':
      return { label: t('appShell.nav.calendar'), icon: 'calendar' };
    case 'memory':
      return { label: t('appShell.nav.memory'), icon: 'memory' };
    case 'activity':
      return { label: t('activity.page.title'), icon: 'activity' };
    case 'settings':
      return { label: t('appShell.nav.settings'), icon: 'settings' };
    default:
      return { label: t('appShell.nav.dashboard'), icon: 'dashboard' };
  }
}

function TabItem({
  tab,
  active,
  dragOver,
  onDragStart,
  onDragOverTab,
  onDragEnd,
  onDrop,
}: {
  tab: Tab;
  active: boolean;
  dragOver: boolean;
  onDragStart: () => void;
  onDragOverTab: () => void;
  onDragEnd: () => void;
  onDrop: () => void;
}) {
  const { t } = useTranslation();
  const { switchTab, closeTab, markEditorFocus } = useTabs();
  const info = useTabInfo(tab.path);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  return (
    <div
      ref={ref}
      role="tab"
      aria-selected={active}
      tabIndex={-1}
      title={info.label}
      draggable
      className={`tab ${active ? 'is-active' : ''} ${dragOver ? 'is-drag-over' : ''}`}
      // Pressing a tab moves focus off the editor before the page is left —
      // note that it had it, so the restored tab can give it back.
      onMouseDownCapture={markEditorFocus}
      onMouseDown={(e) => {
        // Middle press would autoscroll; middle *click* closes (auxclick).
        if (e.button === 1) e.preventDefault();
      }}
      onClick={() => switchTab(tab.id)}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        closeTab(tab.id);
      }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tab.id);
        onDragStart();
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onDragOverTab();
      }}
      onDragEnd={onDragEnd}
      onDrop={(e) => {
        e.preventDefault();
        onDrop();
      }}
    >
      {info.color ? <span className="project-dot" style={{ background: info.color }} /> : <span className="tab-icon">{NAV_ICONS[info.icon]}</span>}
      <span className="tab-label">{info.label}</span>
      <button
        type="button"
        className="tab-close"
        tabIndex={-1}
        title={`${t('tabs.close')} (${altShortcutLabel('W')})`}
        aria-label={t('tabs.close')}
        onMouseDownCapture={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          closeTab(tab.id);
        }}
      >
        ×
      </button>
    </div>
  );
}

/**
 * The tab strip (milestone 38, PLAN.md "Tabs") above the page: one tab per
 * open page, drag to reorder, middle-click or × to close, + (or a double-click
 * on the empty space) for a new tab on the active page's listing. See `lib/tabs.tsx` for what a
 * tab is and how switching works.
 */
export default function TabStrip() {
  const { t } = useTranslation();
  const { tabs, activeId, newTab, moveTab, markEditorFocus } = useTabs();
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  function endDrag() {
    setDraggingId(null);
    setOverId(null);
  }

  return (
    <div className="tab-strip" role="tablist" onDoubleClick={(e) => e.target === e.currentTarget && newTab()}>
      <div className="tab-list" onDoubleClick={(e) => e.target === e.currentTarget && newTab()}>
        {tabs.map((tab) => (
          <TabItem
            key={tab.id}
            tab={tab}
            active={tab.id === activeId}
            dragOver={!!draggingId && draggingId !== tab.id && overId === tab.id}
            onDragStart={() => setDraggingId(tab.id)}
            onDragOverTab={() => setOverId(tab.id)}
            onDragEnd={endDrag}
            onDrop={() => {
              if (draggingId && draggingId !== tab.id) moveTab(draggingId, tabs.findIndex((x) => x.id === tab.id));
              endDrag();
            }}
          />
        ))}
      </div>
      <button
        type="button"
        className="tab-new"
        title={`${t('tabs.new')} (${altShortcutLabel('N')})`}
        aria-label={t('tabs.new')}
        onMouseDownCapture={markEditorFocus}
        onClick={newTab}
      >
        +
      </button>
    </div>
  );
}
