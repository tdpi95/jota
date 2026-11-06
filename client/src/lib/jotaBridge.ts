// Typed accessor for the `window.jota` bridge `electron/src/preload.ts`
// exposes via `contextBridge` (PLAN.md "Desktop shell"). Duplicated by hand
// rather than imported — `electron/` is a separate npm workspace/tsconfig
// from `client/`, same reasoning as `client/src/types.ts` duplicating
// server types.
//
// This bridge only exists inside the Electron shell; `window.jota` is
// `undefined` when the client is opened as a plain page (e.g. hitting the
// Vite dev server directly in a browser for a quick check) — every caller
// must go through `getJotaBridge()` and handle `null` rather than assuming
// `window.jota` is always there.

export interface ReminderSettings {
  enabled: boolean;
  /** 24h "HH:MM" local time, or null when disabled. */
  time: string | null;
}

export interface JotaBridge {
  pickFolder: () => Promise<string | null>;
  getLaunchAtLogin: () => Promise<boolean>;
  setLaunchAtLogin: (enabled: boolean) => Promise<void>;
  getReminderSettings: () => Promise<ReminderSettings>;
  setReminderSettings: (settings: ReminderSettings) => Promise<void>;
  /** Opens `path` in the OS's default file manager (Finder/Explorer/Nautilus).
   * Resolves `true` on success, `false` if the OS reported an error (e.g. the
   * folder was moved/deleted since it was registered) — never rejects. */
  openWorkspaceFolder: (path: string) => Promise<boolean>;
  /** Opens a workspace-relative attachment path (e.g.
   * "attachments/notes/foo.png") with the OS's default app for that file
   * type — see `client/src/lib/attachments.ts`'s `openAttachmentIfPossible`,
   * the click handler that calls this. */
  openAttachment: (relPath: string) => Promise<boolean>;
  /** `false` on macOS/Windows and in dev — only a packaged Linux AppImage
   * has anything for `setDesktopEntryInstalled` to point at. Settings
   * hides the whole control rather than show one that would just throw
   * when this is `false`. */
  canCreateDesktopEntry: () => Promise<boolean>;
  isDesktopEntryInstalled: () => Promise<boolean>;
  /** Adds or removes the `~/.local/share/applications` entry + icon.
   * Rejects if `canCreateDesktopEntry()` is `false`. */
  setDesktopEntryInstalled: (enabled: boolean) => Promise<void>;
  /** Cmd/Ctrl+W (tabs, milestone 38): Electron's default menu binds it to
   * "Close Window", so the main process swallows the keystroke and relays it
   * here instead. Returns the unsubscribe function. */
  onCloseTab: (callback: () => void) => () => void;
}

declare global {
  interface Window {
    jota?: JotaBridge;
  }
}

/** `null` outside the Electron shell (or if the preload script hasn't run
 * yet) — every caller must handle that case rather than assume it's there. */
export function getJotaBridge(): JotaBridge | null {
  return typeof window !== 'undefined' && window.jota ? window.jota : null;
}
