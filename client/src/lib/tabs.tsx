import { useQuery } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import * as api from '../api/client';
import type { Tab, TabEditorState, TabsState } from '../types';
import { IS_MAC } from './shortcuts';
import { useUnsavedChangesGuard } from './unsavedChanges';

/**
 * Tabs (milestone 38, PLAN.md "Tabs"). A tab is a URL, not a mounted page:
 * only one page is ever mounted, switching tabs is `navigate(tab.path)`, and
 * any in-tab navigation (sidebar, a plain link, a slug rename) rewrites the
 * *active* tab's `path`, like a browser tab. What a tab remembers beyond its
 * path — page scroll, and for a note/journal day the editor's mode/cursor
 * (`useTabEditorState`) — is captured as the tab is left and put back when it
 * is returned to.
 */

const SAVE_DEBOUNCE_MS = 300;
const CLOSED_HISTORY_LIMIT = 20;
const SCROLL_RESTORE_MS = 1500;
/** How long a tab-strip mouse-down's "the editor had focus" note stays valid. */
const FOCUS_HINT_MS = 1000;

function newTabId(): string {
  return `tab-${Math.random().toString(36).slice(2, 10)}`;
}

function newDashboardTab(): Tab {
  return { id: newTabId(), path: '/', scrollY: 0 };
}

/** An alert link (milestone 42): `/a/<id>`, or the page it leads to with
 * `?alert=`. The window was opened *for* it, so restoring the saved tabs
 * must not replace it. */
function isAlertLink(path: string): boolean {
  return path.startsWith('/a/') || /[?&]alert=/.test(path);
}

/** Where a new tab (the "+" button) opens, given the page it was pressed on:
 * that page's listing — the notes list from a note, the projects list from a
 * project, the year's entries from a journal day — or the Dashboard where
 * there isn't one. */
export function listingPathFor(path: string): string {
  const [section, year] = path.split('?')[0].split('/').filter(Boolean);
  switch (section) {
    case 'projects':
    case 'notes':
    case 'calendar':
      return `/${section}`;
    case 'journal':
      return year ? `/journal/${year}` : '/journal';
    default:
      return '/';
  }
}

/** Whether a click is the "open in a new tab" gesture — Cmd on macOS (Ctrl-click
 * is a right-click there), Ctrl elsewhere. */
export function isNewTabClick(event: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  if (event.shiftKey || event.altKey) return false;
  return event.button === 0 && (IS_MAC ? event.metaKey : event.ctrlKey);
}

/** For a button/div that navigates itself (rather than an `<a href>`, which
 * `TabsProvider` already handles): returns a function that, given a click (or
 * middle-click `auxclick`) event and its destination, opens it in a new tab
 * when that was the gesture and says so — the caller navigates normally when
 * it returns `false`. */
export function useOpenInNewTab(): (event: { type: string; button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault: () => void }, to: string, state?: unknown) => boolean {
  const tabs = useContext(TabsContext);
  return useCallback(
    (event, to, state) => {
      const wanted = event.type === 'auxclick' ? event.button === 1 : isNewTabClick(event);
      if (!tabs || !wanted) return false;
      event.preventDefault();
      tabs.openTab(to, state);
      return true;
    },
    [tabs],
  );
}

/** Moves the page scroller to `y` and keeps it there while the page behind it
 * loads in (the content is usually still arriving when a tab is returned to),
 * until the user scrolls themselves or `SCROLL_RESTORE_MS` pass. Returns the
 * cancel function. */
function restoreScroll(main: HTMLElement | null, y: number): () => void {
  if (!main) return () => {};
  const start = performance.now();
  let raf = 0;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    main.removeEventListener('wheel', stop);
    main.removeEventListener('pointerdown', stop);
    window.removeEventListener('keydown', stop, true);
  };
  const tick = () => {
    if (stopped) return;
    if (Math.abs(main.scrollTop - y) > 1) main.scrollTop = y;
    if (performance.now() - start < SCROLL_RESTORE_MS) raf = requestAnimationFrame(tick);
    else stop();
  };
  main.addEventListener('wheel', stop, { passive: true });
  main.addEventListener('pointerdown', stop);
  window.addEventListener('keydown', stop, true);
  tick();
  return stop;
}

interface ClosedTab {
  tab: Tab;
  index: number;
}

interface TabsContextValue {
  /** False until the saved tabs have loaded — the routed page isn't rendered
   * before that, so it never mounts for a path the tabs are about to replace. */
  ready: boolean;
  tabs: Tab[];
  activeId: string;
  switchTab: (id: string) => void;
  closeTab: (id: string) => void;
  /** Opens `path` in a new tab right after the active one, or switches to the
   * tab already showing it. `state` is the router state to navigate with
   * (a search line to reveal, a task to highlight). */
  openTab: (path: string, state?: unknown) => void;
  newTab: () => void;
  reopenClosedTab: () => void;
  cycleTab: (delta: 1 | -1) => void;
  jumpToTab: (n: number) => void;
  moveTab: (id: string, toIndex: number) => void;
  /** Notes that the editor had focus at the moment of a tab-strip click, since
   * pressing on a tab moves focus off it before the page is left. */
  markEditorFocus: () => void;
  /** For `useTabEditorState`. */
  claimEditorState: (path: string) => { tabId: string; initial: TabEditorState | null };
  reportEditorState: (tabId: string, path: string, editor: TabEditorState) => void;
  hadEditorFocus: () => boolean;
}

const TabsContext = createContext<TabsContextValue | null>(null);

/** The tabs API; `null` outside `TabsProvider`. */
export function useTabsOptional(): TabsContextValue | null {
  return useContext(TabsContext);
}

export function useTabs(): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error('useTabs must be used inside TabsProvider');
  return ctx;
}

export function TabsProvider({ scrollRef, children }: { scrollRef: RefObject<HTMLElement | null>; children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const path = location.pathname + location.search;
  const confirmNavigation = useUnsavedChangesGuard();

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const confirmRef = useRef(confirmNavigation);
  confirmRef.current = confirmNavigation;
  const pathRef = useRef(path);
  pathRef.current = path;

  const tabsQuery = useQuery({ queryKey: ['tabs'], queryFn: api.getTabsPreference, staleTime: Infinity });

  // The state lives in a ref too, updated synchronously, so two actions in
  // the same event (and the page-unmount reports below) always see each other.
  const [state, setState] = useState<TabsState | null>(null);
  const stateRef = useRef<TabsState | null>(null);
  const workspaceIdRef = useRef<string | null>(null);
  const closedRef = useRef<ClosedTab[]>([]);
  const pendingRestoreRef = useRef<{ tabId: string; y: number } | null>(null);
  const stopRestoreRef = useRef<() => void>(() => {});
  const focusHintRef = useRef({ focused: false, at: 0 });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    const workspaceId = workspaceIdRef.current;
    const current = stateRef.current;
    if (!workspaceId || !current) return;
    api.setTabsPreference(workspaceId, current).catch((err) => console.error('failed to save tabs:', err));
  }, []);

  const update = useCallback(
    (fn: (s: TabsState) => TabsState) => {
      const current = stateRef.current;
      if (!current) return;
      const next = fn(current);
      if (next === current) return;
      stateRef.current = next;
      setState(next);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    },
    [flushSave],
  );

  // Load (and, when the active workspace changes, swap) the saved tab set.
  useEffect(() => {
    if (tabsQuery.isLoading) return;
    const workspaceId = tabsQuery.data?.workspaceId ?? null;
    if (stateRef.current && workspaceId === workspaceIdRef.current) return;

    const switching = stateRef.current !== null;
    // The workspace being left saves under its own id first.
    if (switching) flushSave();
    workspaceIdRef.current = workspaceId;
    closedRef.current = [];

    const saved = tabsQuery.data?.tabs;
    const usable = saved && saved.tabs.length > 0 && saved.tabs.some((t) => t.id === saved.activeId);
    // First load with nothing saved keeps whatever URL the window opened on; a
    // workspace switch starts at the Dashboard (the old workspace's page
    // wouldn't mean anything in the new one).
    let initial: TabsState = usable ? saved : (() => {
      const tab: Tab = switching ? newDashboardTab() : { id: newTabId(), path: pathRef.current, scrollY: 0 };
      return { tabs: [tab], activeId: tab.id };
    })();
    // A window opened on an alert link keeps it, in a tab of its own (or
    // the saved tab already on that page), on top of the restored set.
    if (usable && !switching && isAlertLink(pathRef.current)) {
      const existing = saved.tabs.find((t) => t.path === pathRef.current);
      const tab: Tab = existing ?? { id: newTabId(), path: pathRef.current, scrollY: 0 };
      initial = { tabs: existing ? saved.tabs : [...saved.tabs, tab], activeId: tab.id };
    }
    const active = initial.tabs.find((t) => t.id === initial.activeId)!;
    stateRef.current = initial;
    setState(initial);
    pendingRestoreRef.current = { tabId: active.id, y: active.scrollY };
    if (active.path !== pathRef.current) navigateRef.current(active.path, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabsQuery.data, tabsQuery.isLoading]);

  // In-tab navigation: whatever the location becomes is now the active tab's
  // path. A tab switch navigates *to* the active tab's own path, so it falls
  // through here.
  useEffect(() => {
    update((s) => {
      const active = s.tabs.find((t) => t.id === s.activeId);
      if (!active || active.path === path) return s;
      return { ...s, tabs: s.tabs.map((t) => (t.id === s.activeId ? { id: t.id, path, scrollY: 0 } : t)) };
    });
  }, [path, update]);

  const activeId = state?.activeId;
  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || pending.tabId !== activeId) return;
    pendingRestoreRef.current = null;
    // Not cancelled by this effect's own cleanup: a tab switch changes the
    // active id and then (a render later) the path, which would stop the loop
    // before the page has loaded. A newer restore, or unmount, stops it.
    stopRestoreRef.current();
    stopRestoreRef.current = restoreScroll(scrollRef.current, pending.y);
  }, [activeId, path, scrollRef]);
  useEffect(() => () => stopRestoreRef.current(), []);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushSave();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushSave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushSave);
    };
  }, [flushSave]);

  /** Records the page's scroll on the active tab — called as it is left. */
  const captureScroll = useCallback(() => {
    const main = scrollRef.current;
    if (!main) return;
    const y = Math.round(main.scrollTop);
    update((s) => ({ ...s, tabs: s.tabs.map((t) => (t.id === s.activeId && t.scrollY !== y ? { ...t, scrollY: y } : t)) }));
  }, [scrollRef, update]);

  const activate = useCallback(
    (id: string, navState?: unknown) => {
      const target = stateRef.current?.tabs.find((t) => t.id === id);
      if (!target) return;
      captureScroll();
      update((s) => (s.activeId === id ? s : { ...s, activeId: id }));
      // An explicit target (search line, task highlight) positions the page
      // itself, so the saved scroll stays out of its way.
      pendingRestoreRef.current = navState === undefined ? { tabId: id, y: target.scrollY } : null;
      navigateRef.current(target.path, navState === undefined ? undefined : { state: navState });
    },
    [captureScroll, update],
  );

  const switchTab = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current || current.activeId === id || !current.tabs.some((t) => t.id === id)) return;
      if (!confirmRef.current()) return;
      activate(id);
    },
    [activate],
  );

  const openTab = useCallback(
    (target: string, navState?: unknown) => {
      const current = stateRef.current;
      if (!current) return;
      const existing = current.tabs.find((t) => t.path === target);
      if (existing?.id === current.activeId) {
        navigateRef.current(target, navState === undefined ? undefined : { state: navState });
        return;
      }
      if (!confirmRef.current()) return;
      if (existing) {
        activate(existing.id, navState);
        return;
      }
      captureScroll();
      const tab: Tab = { id: newTabId(), path: target, scrollY: 0 };
      update((s) => {
        const at = s.tabs.findIndex((t) => t.id === s.activeId) + 1;
        return { tabs: [...s.tabs.slice(0, at), tab, ...s.tabs.slice(at)], activeId: tab.id };
      });
      pendingRestoreRef.current = null;
      navigateRef.current(target, navState === undefined ? undefined : { state: navState });
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [activate, captureScroll, scrollRef, update],
  );

  // "+" always adds a tab (never switches to an existing one), opening the
  // active page's listing (`listingPathFor`).
  const addListingTab = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    if (!confirmRef.current()) return;
    captureScroll();
    const active = current.tabs.find((t) => t.id === current.activeId);
    const path = listingPathFor(active?.path ?? '/');
    const tab: Tab = { id: newTabId(), path, scrollY: 0 };
    update((s) => {
      const at = s.tabs.findIndex((t) => t.id === s.activeId) + 1;
      return { tabs: [...s.tabs.slice(0, at), tab, ...s.tabs.slice(at)], activeId: tab.id };
    });
    pendingRestoreRef.current = null;
    navigateRef.current(path);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [captureScroll, scrollRef, update]);

  const closeTab = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const index = current.tabs.findIndex((t) => t.id === id);
      if (index === -1) return;
      const isActive = id === current.activeId;
      if (isActive && !confirmRef.current()) return;

      closedRef.current = [{ tab: current.tabs[index], index }, ...closedRef.current].slice(0, CLOSED_HISTORY_LIMIT);
      const remaining = current.tabs.filter((t) => t.id !== id);
      if (remaining.length === 0) {
        // There is always at least one tab: closing the last one leaves a
        // fresh Dashboard.
        const tab = newDashboardTab();
        update(() => ({ tabs: [tab], activeId: tab.id }));
        pendingRestoreRef.current = null;
        navigateRef.current('/');
        return;
      }
      if (!isActive) {
        update((s) => ({ ...s, tabs: remaining }));
        return;
      }
      const next = remaining[Math.min(index, remaining.length - 1)];
      update(() => ({ tabs: remaining, activeId: next.id }));
      pendingRestoreRef.current = { tabId: next.id, y: next.scrollY };
      navigateRef.current(next.path);
    },
    [update],
  );

  const reopenClosedTab = useCallback(() => {
    const [last, ...rest] = closedRef.current;
    if (!last || !stateRef.current) return;
    if (!confirmRef.current()) return;
    closedRef.current = rest;
    captureScroll();
    const tab: Tab = { ...last.tab, id: newTabId() };
    update((s) => {
      const at = Math.min(last.index, s.tabs.length);
      return { tabs: [...s.tabs.slice(0, at), tab, ...s.tabs.slice(at)], activeId: tab.id };
    });
    pendingRestoreRef.current = { tabId: tab.id, y: tab.scrollY };
    navigateRef.current(tab.path);
  }, [captureScroll, update]);

  const cycleTab = useCallback(
    (delta: 1 | -1) => {
      const current = stateRef.current;
      if (!current || current.tabs.length < 2) return;
      const index = current.tabs.findIndex((t) => t.id === current.activeId);
      const next = current.tabs[(index + delta + current.tabs.length) % current.tabs.length];
      switchTab(next.id);
    },
    [switchTab],
  );

  const jumpToTab = useCallback(
    (n: number) => {
      const target = stateRef.current?.tabs[n - 1];
      if (target) switchTab(target.id);
    },
    [switchTab],
  );

  const moveTab = useCallback(
    (id: string, toIndex: number) => {
      update((s) => {
        const from = s.tabs.findIndex((t) => t.id === id);
        if (from === -1 || from === toIndex) return s;
        const tabs = [...s.tabs];
        const [moved] = tabs.splice(from, 1);
        tabs.splice(Math.max(0, Math.min(toIndex, tabs.length)), 0, moved);
        return { ...s, tabs };
      });
    },
    [update],
  );

  const markEditorFocus = useCallback(() => {
    focusHintRef.current = { focused: !!document.activeElement?.closest('.cm-editor'), at: Date.now() };
  }, []);
  const hadEditorFocus = useCallback(() => focusHintRef.current.focused && Date.now() - focusHintRef.current.at < FOCUS_HINT_MS, []);

  const claimEditorState = useCallback((forPath: string) => {
    const current = stateRef.current;
    const tab = current?.tabs.find((t) => t.id === current.activeId);
    return { tabId: tab?.id ?? '', initial: tab && tab.path === forPath ? (tab.editor ?? null) : null };
  }, []);

  const reportEditorState = useCallback(
    (tabId: string, forPath: string, editor: TabEditorState) => {
      const closed = closedRef.current.find((c) => c.tab.id === tabId && c.tab.path === forPath);
      if (closed) closed.tab = { ...closed.tab, editor };
      update((s) => {
        const tab = s.tabs.find((t) => t.id === tabId);
        // The tab navigated to something else (or was closed) since the page
        // mounted — its editor state no longer applies.
        if (!tab || tab.path !== forPath) return s;
        return { ...s, tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, editor } : t)) };
      });
    },
    [update],
  );

  // Ctrl/Cmd+click and middle-click on any in-app link opens it in a new tab —
  // one place for every `<a href>` (project cards, note rows, backlinks, nav
  // items, wikilinks in Preview, ...). Capture phase, so it runs before
  // React Router's own click handling; a button nested inside the link (a
  // pin toggle) keeps its own behavior.
  const openTabRef = useRef(openTab);
  openTabRef.current = openTab;
  useEffect(() => {
    function internalAnchor(event: MouseEvent): HTMLAnchorElement | null {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.<HTMLAnchorElement>('a[href]');
      if (!anchor) return null;
      const nested = target!.closest('button');
      if (nested && anchor.contains(nested)) return null;
      if ((anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return null;
      const href = anchor.getAttribute('href') ?? '';
      if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/api/')) return null;
      return anchor;
    }
    function onClick(event: MouseEvent) {
      const wanted = event.type === 'auxclick' ? event.button === 1 : isNewTabClick(event);
      if (!wanted) return;
      const anchor = internalAnchor(event);
      if (!anchor) return;
      event.preventDefault();
      event.stopPropagation();
      const taskId = anchor.dataset.taskId;
      openTabRef.current(anchor.getAttribute('href')!, taskId ? { highlightTaskId: taskId } : undefined);
    }
    // A middle-press otherwise starts autoscroll.
    function onMouseDown(event: MouseEvent) {
      if (event.button === 1 && internalAnchor(event)) event.preventDefault();
    }
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, []);

  useEffect(() => () => flushSave(), [flushSave]);

  const value = useMemo<TabsContextValue>(
    () => ({
      ready: state !== null,
      tabs: state?.tabs ?? [],
      activeId: state?.activeId ?? '',
      switchTab,
      closeTab,
      openTab,
      newTab: addListingTab,
      reopenClosedTab,
      cycleTab,
      jumpToTab,
      moveTab,
      markEditorFocus,
      claimEditorState,
      reportEditorState,
      hadEditorFocus,
    }),
    [state, switchTab, closeTab, openTab, addListingTab, reopenClosedTab, cycleTab, jumpToTab, moveTab, markEditorFocus, claimEditorState, reportEditorState, hadEditorFocus],
  );

  return <TabsContext.Provider value={value}>{children}</TabsContext.Provider>;
}

/** Router state that positions the page itself — a search result's line, the
 * quick-journal shortcut's focus request — and so wins over a restored view. */
function hasExplicitTarget(state: unknown): boolean {
  const s = state as { searchLine?: unknown; focusEditor?: unknown } | null;
  return !!s && (typeof s.searchLine === 'number' || !!s.focusEditor);
}

/**
 * For a page with a note/journal editor (`NoteBodyEditor`, `JournalDayPage`):
 * returns the editor view this page's tab had when it was last left (to apply
 * on mount — or `null`), and reports the editor's current view to the tab when
 * the page unmounts, via `getCurrent` (null = nothing to report, leave the
 * tab's saved state alone). Positions are only reported, never applied, here.
 */
export function useTabEditorState(getCurrent: () => TabEditorState | null): TabEditorState | null {
  const tabs = useTabsOptional();
  const location = useLocation();
  const path = location.pathname + location.search;
  const getRef = useRef(getCurrent);
  getRef.current = getCurrent;
  const [claim] = useState(() => {
    const claimed = tabs?.claimEditorState(path) ?? { tabId: '', initial: null };
    return { tabId: claimed.tabId, initial: hasExplicitTarget(location.state) ? null : claimed.initial };
  });

  // A layout-effect cleanup runs while the editor (and its ref) is still
  // there — a passive one would already find it torn down.
  useLayoutEffect(
    () => () => {
      if (!tabs || !claim.tabId) return;
      let current = getRef.current();
      if (!current) return;
      if (current.mode === 'edit' && tabs.hadEditorFocus()) current = { ...current, focused: true };
      tabs.reportEditorState(claim.tabId, path, current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  return claim.initial;
}
