import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { todayStr, yearOf } from '../lib/date';
import { useTabs } from '../lib/tabs';
import { useUnsavedChangesGuard } from '../lib/unsavedChanges';
import QuickAddTaskModal from './QuickAddTaskModal';
import SearchModal from './SearchModal';

/** Cmd/Ctrl+1..6 and Cmd/Ctrl+, — one per sidebar nav item, same
 * top-to-bottom order, "," for Settings matching the VS Code/Slack/macOS
 * convention for a preferences shortcut. `/journal` (not a specific date)
 * so it goes through the same "-> today" redirect as clicking the sidebar's
 * own Journal link. */
const NAV_SHORTCUTS: Record<string, string> = {
  '1': '/',
  '2': '/projects',
  '3': '/journal',
  '4': '/notes',
  '5': '/calendar',
  '6': '/memory',
  ',': '/settings',
};

/**
 * Global keyboard shortcuts — mounted once in `AppShell`, *outside* the
 * routed `Outlet`, so it stays mounted (and listening) across every page
 * rather than needing to be repeated per-page. Handles:
 *
 * - Cmd/Ctrl+1..6, Cmd/Ctrl+, — jump straight to a sidebar destination
 *   (`NAV_SHORTCUTS` above).
 * - Cmd/Ctrl+K — open the "search everything" popup (`SearchModal`) from
 *   any page.
 * - Alt+T (also Cmd/Ctrl+T) — quick-add a task from anywhere, via the same
 *   `QuickAddTaskModal` the Dashboard's own "+ Add task" button opens.
 * - Cmd/Ctrl+J — jump to today's journal entry with the editor already
 *   focused, ready to type (vs. plain Cmd/Ctrl+3, which just opens the
 *   page).
 * - Tabs (milestone 38): Alt+N new tab, Alt+W close it, Alt+Shift+T reopen
 *   the last closed one, Alt+PgDn/PgUp cycle, Alt+1…9 jump to tab N.
 *
 * Browser-safe keys (milestone 43): in a regular browser tab, Chrome and
 * Firefox keep Ctrl+T/N/W, Ctrl+Shift+T, Ctrl+Tab and Ctrl+PgUp/PgDn for
 * their own tabs and never send them to the page, so every tab and
 * quick-add action has an Alt/Option form, and the on-screen hints show
 * that one. The Ctrl/Cmd forms still work where the page gets them: in
 * jota's own app window (`jota open`'s `--app` window or the installed
 * PWA), where Chromium reserves no keys. Matched on `e.code` so Option on a
 * Mac (which turns letters into symbols) works the same.
 *
 * Every one of these can navigate away from a half-filled form elsewhere on
 * the current page (a task/project `Modal`, the compact add-task row) —
 * each checks `useUnsavedChangesGuard` first and backs out silently if the
 * user declines the confirmation, same as a browser's own "leave site?"
 * prompt.
 */
export default function KeyboardShortcuts() {
  const navigate = useNavigate();
  const confirmNavigation = useUnsavedChangesGuard();
  const tabs = useTabs();
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [quickAddTaskOpen, setQuickAddTaskOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    /** Runs a tab action with any open popup dismissed first — the popups
     * belong to the page being left. */
    function tabAction(e: KeyboardEvent, run: () => void) {
      e.preventDefault();
      setQuickAddTaskOpen(false);
      setSearchOpen(false);
      run();
    }

    function onKeyDown(e: KeyboardEvent) {
      const t = tabsRef.current;
      const mod = e.metaKey || e.ctrlKey;
      // Alt alone (Option on a Mac): the browser-safe forms.
      const alt = e.altKey && !e.ctrlKey && !e.metaKey;
      if (alt && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        tabAction(e, () => t.jumpToTab(Number(e.code.slice(5))));
        return;
      }
      const cyclePlain = e.ctrlKey && !e.altKey && (e.key === 'Tab' || e.key === 'PageDown' || e.key === 'PageUp');
      const cycleAlt = alt && !e.shiftKey && (e.key === 'PageDown' || e.key === 'PageUp');
      if (cyclePlain || cycleAlt) {
        const backwards = e.key === 'PageUp' || (e.key === 'Tab' && e.shiftKey);
        tabAction(e, () => t.cycleTab(backwards ? -1 : 1));
        return;
      }
      if ((alt || (mod && !e.altKey)) && !e.shiftKey && e.code === 'KeyW') {
        tabAction(e, () => t.closeTab(t.activeId));
        return;
      }
      if ((alt || (mod && !e.altKey)) && !e.shiftKey && e.code === 'KeyN') {
        tabAction(e, () => t.newTab());
        return;
      }
      if ((alt || (mod && !e.altKey)) && e.shiftKey && e.code === 'KeyT') {
        tabAction(e, () => t.reopenClosedTab());
        return;
      }
      if (alt && !e.shiftKey && e.code === 'KeyT') {
        e.preventDefault();
        if (!confirmNavigation()) return;
        setQuickAddTaskOpen(true);
        return;
      }

      if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return;

      const key = e.key.toLowerCase();

      if (key === 'k') {
        e.preventDefault();
        if (!confirmNavigation()) return;
        setSearchOpen(true);
        return;
      }

      if (key === 't') {
        e.preventDefault();
        if (!confirmNavigation()) return;
        setQuickAddTaskOpen(true);
        return;
      }

      if (key === 'j') {
        e.preventDefault();
        if (!confirmNavigation()) return;
        setQuickAddTaskOpen(false);
        setSearchOpen(false);
        const today = todayStr();
        navigate(`/journal/${yearOf(today)}/${today}`, { state: { focusEditor: true } });
        return;
      }

      const path = NAV_SHORTCUTS[e.key];
      if (!path) return;
      e.preventDefault();
      if (!confirmNavigation()) return;
      setQuickAddTaskOpen(false);
      setSearchOpen(false);
      navigate(path);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate, confirmNavigation]);

  return (
    <>
      {quickAddTaskOpen && <QuickAddTaskModal onClose={() => setQuickAddTaskOpen(false)} />}
      {searchOpen && <SearchModal onClose={() => setSearchOpen(false)} />}
    </>
  );
}
