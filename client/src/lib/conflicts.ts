/** Edits that clash with one made elsewhere (milestone 22, PLAN.md
 * "Concurrent writes"): the question a form asks, and the text an editor
 * couldn't save. */
import { getWindowWorkspace } from './workspaceScope';

export type Values = Record<string, unknown>;

export interface FieldConflict {
  field: string;
  mine: unknown;
  theirs: unknown;
}

// ------------------------------------------------------------ forms: ask

export interface ConflictQuestion {
  fields: FieldConflict[];
  answer: (keepMine: boolean) => void;
}

let ask: ((question: ConflictQuestion) => void) | null = null;

/** `ConflictDialog` registers itself here. */
export function setConflictAsker(next: typeof ask): void {
  ask = next;
}

/** Shows both versions of the clashing fields; resolves to whether to keep
 * the ones typed here. */
export function askConflict(fields: FieldConflict[]): Promise<boolean> | null {
  return ask ? new Promise((answer) => ask!({ fields, answer })) : null;
}

// ------------------------------------------------------------ editors: drafts

/** Text that couldn't be saved, with what it was based on. Kept until it is
 * saved or thrown away, so leaving the page or reloading doesn't lose it.
 * sessionStorage: only this window, and cleared on signing out. */
export interface Draft {
  /** Where to open it. */
  path: string;
  label: string;
  values: Values;
  base: Values;
}

const PREFIX = 'jota-draft:';
const listeners = new Set<() => void>();
/** Editors on screen show their own state. */
const open = new Set<string>();
let snapshot: Draft[] | null = null;

const storageKey = (path: string) => `${PREFIX}${getWindowWorkspace() ?? ''}:${path}`;

function changed(): void {
  snapshot = null;
  listeners.forEach((listener) => listener());
}

export function getDraft(path: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(storageKey(path));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

/** `key` is from `draftKey`, taken when the editor opened: the window may
 * have moved to another workspace by the time a save fails. */
export function putDraft(key: string, draft: Draft | null): void {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else if (sessionStorage.getItem(key) === null) return;
    else sessionStorage.removeItem(key);
  } catch {
    /* storage blocked or full: the text stays in the open editor */
  }
  changed();
}

export const draftKey = storageKey;

export function editorOpened(key: string): () => void {
  open.add(key);
  changed();
  return () => {
    open.delete(key);
    changed();
  };
}

export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Drafts of this workspace whose editor isn't on screen. */
export function closedDrafts(): Draft[] {
  if (snapshot) return snapshot;
  const found: Draft[] = [];
  try {
    const prefix = storageKey('');
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)!;
      if (key.startsWith(prefix) && !open.has(key)) found.push(JSON.parse(sessionStorage.getItem(key)!) as Draft);
    }
  } catch {
    /* nothing kept */
  }
  snapshot = found;
  return found;
}
