/**
 * Which workspace this window is on (milestone 50, PLAN.md "Workspaces").
 * Kept per window, so two windows can work in different ones; the server
 * only remembers which was opened last, for a window that has no choice yet.
 * sessionStorage survives a reload and isn't shared between windows.
 */
const KEY = 'jota-workspace';
let current: string | null = null;
try {
  current = sessionStorage.getItem(KEY);
} catch {
  /* storage blocked: remembered until a reload */
}

export function getWindowWorkspace(): string | null {
  return current;
}

export function setWindowWorkspace(id: string | null): void {
  current = id;
  try {
    if (id) sessionStorage.setItem(KEY, id);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* as above */
  }
}

/** URL of a file in this window's workspace, from its path in it
 * (`attachments/notes/x.png`). An image or link can't send the header every
 * other request does, so the workspace goes in the URL. */
export function workspaceFileUrl(relPath: string): string {
  return `/api/${relPath}${current ? `?workspace=${encodeURIComponent(current)}` : ''}`;
}

/** Autosaves still waiting on their debounce, each saving right now. */
const pendingSaves = new Set<() => Promise<unknown>>();

/** Registers an editor's "save now"; returns the unregister function. */
export function registerPendingSave(save: () => Promise<unknown>): () => void {
  pendingSaves.add(save);
  return () => pendingSaves.delete(save);
}

/** Call before moving the window to another workspace: text typed a moment
 * ago must be saved where it was typed, not in the next workspace (whose
 * journal has the same dates). A failed save doesn't block the move. */
export async function flushPendingSaves(): Promise<void> {
  await Promise.allSettled([...pendingSaves].map((save) => save()));
}
