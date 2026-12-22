import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import * as api from '../api/client';
import { draftKey, editorOpened, getDraft, putDraft, type FieldConflict, type Values } from './conflicts';
import { registerPendingSave } from './workspaceScope';

// Every autosave is also a git commit (PLAN.md: every write is committed,
// that's the undo mechanism) — a short delay would commit on almost every
// thinking pause. User-configurable in Settings; this is only the value
// used before that preference has loaded, so it must match the server's
// default. Leaving the page saves at once regardless.
const DEFAULT_DELAY_MS = 30_000;

export type SaveState = 'idle' | 'unsaved' | 'saving' | 'saved';

/**
 * The journal and note editors' text: loads it, saves it after a pause (and
 * on leaving), and notices when it was changed elsewhere meanwhile
 * (milestone 22). Must be mounted once per item (`key={...}`).
 *
 * `save` sends `values` with `base` (what the edit started from) and
 * returns the item's fields as saved.
 */
export function useAutosave<T extends object>(opts: {
  path: string;
  label: string;
  empty: T;
  loaded: T | undefined;
  save: (values: T, base: T) => Promise<T>;
  /** Swaps out values that can't be saved as they are (a blank title). */
  prepare?: (values: T, base: T) => T;
}) {
  const intervalQuery = useQuery({ queryKey: ['autosaveIntervalPreference'], queryFn: api.getAutosaveIntervalPreference });
  const delayMs = intervalQuery.data ? intervalQuery.data.autosaveIntervalSeconds * 1000 : DEFAULT_DELAY_MS;

  const [values, setValues] = useState<T>(opts.empty);
  const [state, setState] = useState<SaveState>('idle');
  const [conflict, setConflict] = useState<{ fields: string[]; current: Values } | null>(null);

  const optsRef = useRef(opts);
  optsRef.current = opts;
  const keyRef = useRef(draftKey(opts.path));
  // Refs, not state: timers and the save on leaving need the latest.
  const latest = useRef(values);
  const base = useRef(opts.empty);
  const conflictRef = useRef<typeof conflict>(null);
  // Set only when the user edits, never by comparing with loaded data:
  // loading and editing would otherwise race and save an empty text.
  const dirty = useRef(false);
  const saving = useRef(false);
  const started = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Saves run one after another, or the second would clash with the first.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  function show(next: T) {
    latest.current = next;
    setValues(next);
  }
  function setClash(next: typeof conflict) {
    conflictRef.current = next;
    setConflict(next);
  }
  function stopTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  function keepDraft() {
    const { path, label } = optsRef.current;
    putDraft(keyRef.current, { path, label, values: latest.current as Values, base: base.current as Values });
  }

  /** Saves now; resolves to whether everything typed is saved. */
  function flush(): Promise<boolean> {
    stopTimer();
    const run = queue.current.then(async () => {
      if (!dirty.current) return true;
      if (conflictRef.current) return false; // waits for the user's choice
      dirty.current = false;
      saving.current = true;
      setState('saving');
      const { save, prepare } = optsRef.current;
      const sent = prepare ? prepare(latest.current, base.current) : latest.current;
      try {
        const saved = await save(sent, base.current);
        base.current = sent;
        if (!dirty.current) {
          // Fields changed elsewhere and not here come back with the save.
          const theirs = Object.keys(sent).filter((k) => JSON.stringify(saved[k as keyof T]) !== JSON.stringify(sent[k as keyof T]));
          if (theirs.length > 0) {
            const update = Object.fromEntries(theirs.map((k) => [k, saved[k as keyof T]]));
            base.current = { ...sent, ...update };
            show({ ...latest.current, ...update });
          }
          setState('saved');
        }
        putDraft(keyRef.current, null);
        return !dirty.current;
      } catch (err) {
        // Still unsaved, so reloaded data can't replace it; the next edit,
        // or signing in again, retries.
        dirty.current = true;
        setState('unsaved');
        if (err instanceof api.ApiError && err.conflict) setClash(err.conflict);
        else console.error(`autosave of ${optsRef.current.path} failed:`, err);
        keepDraft();
        return false;
      } finally {
        saving.current = false;
      }
    });
    queue.current = run;
    return run;
  }

  function change(patch: Partial<T>) {
    dirty.current = true;
    show({ ...latest.current, ...patch });
    setState('unsaved');
    stopTimer();
    if (conflictRef.current) keepDraft();
    else timer.current = setTimeout(() => void flush(), delayMs);
  }

  /** Answers the conflict: the clashing fields become ours or theirs. */
  function resolve(keepMine: boolean) {
    const clash = conflictRef.current;
    if (!clash) return;
    const theirs = Object.fromEntries(clash.fields.map((f) => [f, clash.current[f]])) as Partial<T>;
    base.current = { ...base.current, ...theirs };
    if (!keepMine) show({ ...latest.current, ...theirs });
    setClash(null);
    void flush();
  }

  /** Forgets what isn't saved: the file is about to be deleted, or an undo
   * in History replaced it. */
  function discard() {
    stopTimer();
    dirty.current = false;
    setClash(null);
    setState('idle');
    putDraft(keyRef.current, null);
  }

  const { loaded } = opts;
  useEffect(() => {
    if (!loaded) return;
    if (!started.current) {
      started.current = true;
      const draft = getDraft(optsRef.current.path);
      if (draft) {
        base.current = draft.base as T;
        show({ ...loaded, ...(draft.values as T) });
        dirty.current = true;
        void flush();
        return;
      }
    }
    if (dirty.current || saving.current) return;
    base.current = loaded;
    show(loaded);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const save = () => flushRef.current();
    const close = editorOpened(keyRef.current);
    const unregister = registerPendingSave(save);
    return () => {
      unregister();
      close();
      void save();
    };
  }, []);

  const fields: FieldConflict[] | null =
    conflict && conflict.fields.map((field) => ({ field, mine: values[field as keyof T], theirs: conflict.current[field] }));
  return { values, state, change, flush, discard, conflict: fields, resolve };
}
