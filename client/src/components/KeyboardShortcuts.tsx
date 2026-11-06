import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { todayStr, yearOf } from '../lib/date';
import { getJotaBridge } from '../lib/jotaBridge';
import { useTabs } from '../lib/tabs';
import { useUnsavedChangesGuard } from '../lib/unsavedChanges';
import QuickAddTaskModal from './QuickAddTaskModal';
import SearchModal from './SearchModal';

/** Cmd/Ctrl+1..5 and Cmd/Ctrl+, — one per sidebar nav item, same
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
  ',': '/settings',
};

/**
 * Global keyboard shortcuts — mounted once in `AppShell`, *outside* the
 * routed `Outlet`, so it stays mounted (and listening) across every page
 * rather than needing to be repeated per-page. Handles:
 *
 * - Cmd/Ctrl+1..5, Cmd/Ctrl+, — jump straight to a sidebar destination
 *   (`NAV_SHORTCUTS` above).
 * - Cmd/Ctrl+K — open the "search everything" popup (`SearchModal`) from
 *   any page. Originally Dashboard-only (a plain `useEffect` window
 *   listener scoped to that one page's lifetime) — moved here after a
 *   report that it silently did nothing anywhere else, since the listener
 *   that handled it simply wasn't mounted once you'd navigated away.
 * - Cmd/Ctrl+T — quick-add a task from anywhere, via the same
 *   `QuickAddTaskModal` the Dashboard's own "+ Add task" button opens.
 * - Cmd/Ctrl+J — jump to today's journal entry with the editor already
 *   focused, ready to type (vs. plain Cmd/Ctrl+3, which just opens the
 *   page).
 * - Tabs (milestone 38): Ctrl+Tab / Ctrl+Shift+Tab (also Ctrl+PgDn/PgUp)
 *   cycle, Cmd/Ctrl+N opens a new tab (same as the strip's +), Cmd/Ctrl+W
 *   closes the tab, Cmd/Ctrl+Shift+T reopens the last closed one, Alt+1…9 jumps to tab N. Cmd/Ctrl+W never reaches the page in
 *   Electron (its menu binds it to "Close Window") — the main process
 *   intercepts it and relays it over the preload bridge (`onCloseTab`); the
 *   keydown handling below is for running the client in a plain browser.
 *
 * No Shift needed for K/T/J — nothing else in the app claims plain
 * Cmd/Ctrl+K/T/J, and (like the digit/comma shortcuts) this is a
 * single-`BrowserWindow` Electron app, so none of these keys' usual
 * browser-chrome meaning (new tab / bookmarks / address-bar search) applies
 * here — "new tab" in particular is Cmd/Ctrl+T's *task* here, with the tab
 * strip's own + button for a new tab.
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
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        tabAction(e, () => t.jumpToTab(Number(e.code.slice(5))));
        return;
      }
      if (e.ctrlKey && !e.altKey && (e.key === 'Tab' || e.key === 'PageDown' || e.key === 'PageUp')) {
        const backwards = e.key === 'PageUp' || (e.key === 'Tab' && e.shiftKey);
        tabAction(e, () => t.cycleTab(backwards ? -1 : 1));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'w' && !e.shiftKey) {
        tabAction(e, () => t.closeTab(t.activeId));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        tabAction(e, () => t.newTab());
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.shiftKey && e.key.toLowerCase() === 't') {
        tabAction(e, () => t.reopenClosedTab());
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
    const offCloseTab = getJotaBridge()?.onCloseTab?.(() => {
      setQuickAddTaskOpen(false);
      setSearchOpen(false);
      tabsRef.current.closeTab(tabsRef.current.activeId);
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      offCloseTab?.();
    };
  }, [navigate, confirmNavigation]);

  return (
    <>
      {quickAddTaskOpen && <QuickAddTaskModal onClose={() => setQuickAddTaskOpen(false)} />}
      {searchOpen && <SearchModal onClose={() => setSearchOpen(false)} />}
    </>
  );
}
