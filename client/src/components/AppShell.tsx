import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';

import { shortcutLabel } from '../lib/shortcuts';
import { TabsProvider, useTabs } from '../lib/tabs';
import { NAV_ICONS } from './navIcons';
import AlertBar from './AlertBar';
import AlertNotifier from './AlertNotifier';
import CalendarSidebar from './CalendarSidebar';
import ConflictDialog, { UnsavedDrafts } from './ConflictDialog';
import EncryptionHost from './EncryptionHost';
import KeyboardShortcuts from './KeyboardShortcuts';
import PageErrorBoundary from './PageErrorBoundary';
import TabStrip from './TabStrip';
import VaultChangePoller from './VaultChangePoller';
import WorkspaceSwitcher from './WorkspaceSwitcher';

/** Cmd/Ctrl+1..6, Cmd/Ctrl+, — see `KeyboardShortcuts` for the actual key
 * handling; shown here purely as each nav item's hover tooltip so the
 * shortcuts are discoverable. Keyed by the same `icon` name `NavItem`
 * already takes, not by route, so it can't drift out of sync with
 * `NAV_SHORTCUTS` there by accident (same order, top to bottom). */
const NAV_SHORTCUT_HINTS: Record<string, string> = {
  dashboard: shortcutLabel('1'),
  projects: shortcutLabel('2'),
  journal: shortcutLabel('3'),
  notes: shortcutLabel('4'),
  calendar: shortcutLabel('5'),
  memory: shortcutLabel('6'),
  settings: shortcutLabel(','),
};

function NavItem({ to, label, icon, end }: { to: string; label: string; icon: string; end?: boolean }) {
  const hint = NAV_SHORTCUT_HINTS[icon];
  return (
    <NavLink to={to} end={end} title={hint ? `${label} (${hint})` : label} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
      {NAV_ICONS[icon]}
      {label}
    </NavLink>
  );
}

/** The routed page. Waits for the saved tabs (so the page never mounts for a
 * path they're about to replace) and is keyed by the active tab, so switching
 * tabs always remounts it — which is what flushes the autosave editors and
 * lets each tab's own editor state be put back, even for two tabs on the
 * same path. */
function TabbedPage() {
  const { ready, activeId } = useTabs();
  return <PageErrorBoundary>{ready ? <Outlet key={activeId} /> : null}</PageErrorBoundary>;
}

/**
 * App-wide layout: sidebar nav + tab strip + routed page content +
 * `WorkspaceSwitcher` (multi-workspace open/switch, milestone 16) +
 * `CalendarSidebar` (month grid, milestone 13) + `VaultChangePoller`
 * (auto-refresh after an out-of-band vault change, e.g. an MCP agent's writes
 * — renders nothing). Tabs (milestone 38) wrap everything, since the
 * keyboard shortcuts, the strip and every page's links all use them.
 */
export default function AppShell() {
  const { t } = useTranslation();
  const mainRef = useRef<HTMLElement>(null);
  return (
    <TabsProvider scrollRef={mainRef}>
      <div className="app">
        <VaultChangePoller />
        <AlertNotifier />
        <EncryptionHost />
        <ConflictDialog />
        <KeyboardShortcuts />
        <aside className="sidebar">
          <WorkspaceSwitcher />
          <nav className="nav">
            <NavItem to="/" end label={t('appShell.nav.dashboard')} icon="dashboard" />
            <NavItem to="/projects" label={t('appShell.nav.projects')} icon="projects" />
            <NavItem to="/journal" label={t('appShell.nav.journal')} icon="journal" />
            <NavItem to="/notes" label={t('appShell.nav.notes')} icon="notes" />
            <NavItem to="/calendar" label={t('appShell.nav.calendar')} icon="calendar" />
            <NavItem to="/memory" label={t('appShell.nav.memory')} icon="memory" />
            <NavItem to="/settings" label={t('appShell.nav.settings')} icon="settings" />
          </nav>
          <CalendarSidebar />
        </aside>
        <div className="main-col">
          <TabStrip />
          <main className="main" ref={mainRef}>
            <AlertBar />
            <UnsavedDrafts />
            <TabbedPage />
          </main>
        </div>
      </div>
    </TabsProvider>
  );
}
