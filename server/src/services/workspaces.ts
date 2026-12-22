// Workspace management service — the one implementation of "add/open/remove
// a workspace" that both routes/workspaces.ts and (later) the MCP server
// call. See PLAN.md "Workspaces" and milestone 2.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { assertWithinQuota } from '../lib/diskUsage.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { assertNoLinks, assertOwnWorkspacePath, userWorkspacesDir } from '../lib/vaultPaths.js';
import { currentContext } from '../lib/context.js';
import { didYouMean } from '../lib/didYouMean.js';
import { HttpError } from '../lib/httpError.js';
import { reconcileWorkspace } from '../lib/index/reindex.js';
import { withSyncLock } from '../lib/sync/lock.js';
import { ensureGitHistory } from '../lib/vaultGit.js';
import { readRegistry, scaffoldWorkspaceDirs, writeRegistry, type DailyQuotePick, type TabsState, type WeatherLocation, type WorkspaceEntry, type WorkspaceSyncConfig } from '../lib/workspaces.js';

/**
 * Best-effort reconciliation on open/add (PLAN.md "Sync strategy —
 * reconciliation, not blind reparsing": "runs whenever a workspace is
 * opened, not just process boot") — documented there from the start, but
 * never actually wired in until this was found the hard way: a schema/cache
 * addition (milestone 25's `body`/FTS columns) silently produced empty
 * search results for a workspace that had been open since before the
 * upgrade and had nothing else trigger `reconcileWorkspace` (that only ever
 * ran from a *write* path — create/update/delete a task/note/journal entry —
 * never from opening/switching a workspace). Same best-effort footing as
 * every write path's own reconcile call: log and continue on failure, never
 * block the open itself on it.
 */
function reconcileOnOpen(workspacePath: string): void {
  try {
    reconcileWorkspace(workspacePath);
  } catch (err) {
    console.error(`[workspaces] index reconcile failed for ${workspacePath}:`, (err as Error).message);
  }
}

/** Structured error for the routes layer to translate into an HTTP status. */
export class WorkspaceServiceError extends HttpError {
  constructor(message: string, statusCode: number, code?: string) {
    super(message, statusCode, code);
    this.name = 'WorkspaceServiceError';
  }
}

export interface AddWorkspaceInput {
  /** Local mode only; on a server the folder is made from the name. */
  path?: string;
  name?: string;
}

/** PLAN.md "Daily reminder": "default '20:00' on a newly-added workspace". */
const DEFAULT_REMINDER_TIME = '20:00';

export interface ReminderSettings {
  enabled: boolean;
  /** 24h "HH:MM" local time, or null when disabled. */
  time: string | null;
}

export function listWorkspaces(homeDir?: string): WorkspaceEntry[] {
  return readRegistry(homeDir).workspaces;
}

/**
 * The workspace this work is about (milestone 50): the one the window asked
 * for (`X-Jota-Workspace`), looked up in the current user's own list, else
 * the one opened last. An id that isn't in the list is a 404 with a code the
 * client recovers from, the same whether it was removed or never theirs.
 */
export function getActiveWorkspace(homeDir?: string): WorkspaceEntry | null {
  const registry = readRegistry(homeDir);
  const { workspaceId } = currentContext();
  if (workspaceId !== null) {
    const wanted = registry.workspaces.find((w) => w.id === workspaceId);
    if (!wanted) throw unknownWorkspace();
    return usable(wanted);
  }
  if (!registry.activeWorkspaceId) return null;
  const active = registry.workspaces.find((w) => w.id === registry.activeWorkspaceId);
  return active ? usable(active) : null;
}

/** How long after a window's last request its workspace still counts as in
 * use. Windows poll every few seconds, hidden ones about once a minute. */
const IN_USE_MS = 10 * 60_000;
const lastUsed = new Map<string, number>();
/** Folders scaffolded and indexed since this process started. */
const prepared = new Set<string>();

const unknownWorkspace = () => new WorkspaceServiceError('this workspace is no longer in your list', 404, 'unknown-workspace');

export function requireKnownWorkspace(id: string): void {
  if (!listWorkspaces().some((w) => w.id === id)) throw unknownWorkspace();
}

/** Server mode: a workspace is only used from inside its owner's folder and
 * once it's known to contain no links. */
function usable(entry: WorkspaceEntry): WorkspaceEntry {
  if (getJotaMode() === 'server') {
    assertOwnWorkspacePath(entry.path);
    if (!prepared.has(entry.path) && fs.existsSync(entry.path)) prepareWorkspace(entry.path);
  }
  return entry;
}

/** After a pull, which may have brought in anything. */
export function recheckLinks(workspacePath: string): void {
  prepared.delete(workspacePath);
  assertNoLinks(workspacePath);
  prepared.add(workspacePath);
}

function localWorkspacePath(input: AddWorkspaceInput): string {
  if (!input.path?.trim()) throw new WorkspaceServiceError('path is required', 400);
  return path.resolve(input.path);
}

/** `<root>/<username>/<name>`. A folder already there is opened as it is,
 * which is how an existing workspace is brought in. */
function serverWorkspacePath(input: AddWorkspaceInput): string {
  if (input.path !== undefined) throw new WorkspaceServiceError('on a server a workspace has a name, not a path', 400);
  const folder = (input.name ?? '').replace(new RegExp(INVALID_FOLDER_CHARS, 'g'), '-').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 100).trim();
  if (folder === '') throw new WorkspaceServiceError('name is required', 400);
  validateFolderName(folder);
  assertWithinQuota();
  return path.join(userWorkspacesDir(), folder);
}

function prepareWorkspace(workspacePath: string): void {
  assertOwnWorkspacePath(workspacePath);
  assertNoLinks(workspacePath);
  prepared.add(workspacePath);
  scaffoldWorkspaceDirs(workspacePath);
  ensureGitHistory(workspacePath);
  reconcileOnOpen(workspacePath);
}

/** Notes that a window is using this workspace. The first time since the
 * server started it's also brought up to date, as opening it would: a window
 * can still be on a workspace that isn't the one opened last. */
export function touchWorkspace(id: string, homeDir?: string): void {
  const entry = listWorkspaces(homeDir).find((w) => w.id === id);
  if (!entry) return;
  lastUsed.set(id, Date.now());
  if (!prepared.has(entry.path) && fs.existsSync(entry.path)) prepareWorkspace(entry.path);
}

/** The workspace opened last plus any a window is still on: what auto sync
 * keeps in sync. */
export function workspacesInUse(homeDir?: string, nowMs = Date.now()): WorkspaceEntry[] {
  const registry = readRegistry(homeDir);
  return registry.workspaces.filter((w) => w.id === registry.activeWorkspaceId || nowMs - (lastUsed.get(w.id) ?? -Infinity) < IN_USE_MS);
}

/** Same as getActiveWorkspace, but throws a structured 400 instead of
 * returning null — used by routes (index/vault) that only make sense against
 * a currently-open workspace. */
export function getActiveWorkspaceOrThrow(homeDir?: string): WorkspaceEntry {
  const workspace = getActiveWorkspace(homeDir);
  if (!workspace) throw new WorkspaceServiceError('no active workspace', 400);
  return workspace;
}

/**
 * Looks up a registered workspace from a reference an agent passed to an
 * MCP tool's `workspace` argument (PLAN.md "Agent access via MCP", milestone
 * 39): its id, else its display name (case-insensitive), else its folder
 * path. Never touches the registry's active pointer — targeting a workspace
 * from MCP doesn't switch what the app has open. Errors are worded for the
 * agent to self-correct: an unknown reference lists close names, a name two
 * workspaces share asks for the id, and a registered folder that no longer
 * exists is refused rather than silently re-scaffolded empty.
 */
export function resolveWorkspaceRef(ref: string, homeDir?: string): WorkspaceEntry {
  const wanted = ref.trim();
  const workspaces = listWorkspaces(homeDir);

  let entry = workspaces.find((w) => w.id === wanted);
  if (!entry) {
    const byName = workspaces.filter((w) => w.name.toLowerCase() === wanted.toLowerCase());
    if (byName.length > 1) {
      const ids = byName.map((w) => `${w.id} (${w.path})`).join(', ');
      throw new WorkspaceServiceError(`more than one workspace is named "${wanted}" — pass its id instead: ${ids}`, 409);
    }
    entry = byName[0];
  }
  if (!entry && path.isAbsolute(wanted)) {
    const resolved = path.resolve(wanted);
    entry = workspaces.find((w) => path.resolve(w.path) === resolved);
  }
  if (!entry) {
    const suggestions = didYouMean(wanted.toLowerCase(), workspaces.map((w) => w.name.toLowerCase()))
      .map((lower) => workspaces.find((w) => w.name.toLowerCase() === lower)!.name);
    const hint = suggestions.length
      ? `did you mean: ${suggestions.map((s) => `"${s}"`).join(', ')}?`
      : `known workspaces: ${workspaces.map((w) => `"${w.name}"`).join(', ') || '(none)'} — see list_workspaces`;
    throw new WorkspaceServiceError(`no workspace "${wanted}", ${hint}`, 404);
  }
  if (!fs.existsSync(entry.path)) {
    throw new WorkspaceServiceError(`workspace "${entry.name}"'s folder no longer exists: ${entry.path}`, 404);
  }
  return entry;
}

/**
 * Registers a folder as a workspace and makes it the active one — the
 * "+ Open folder" flow. Adopting an already-registered path (re-opening it
 * from the OS picker) just activates the existing entry rather than creating
 * a duplicate. Scaffolds `.jota/`/`projects/`/`journal/` and `git init`s the
 * folder if needed; an existing folder with content is adopted as-is.
 */
export function addWorkspace(input: AddWorkspaceInput, homeDir?: string): WorkspaceEntry {
  const resolvedPath = getJotaMode() === 'server' ? serverWorkspacePath(input) : localWorkspacePath(input);
  const registry = readRegistry(homeDir);

  const existing = registry.workspaces.find((w) => w.path === resolvedPath);
  if (existing) return openWorkspace(existing.id, homeDir);

  if (fs.existsSync(resolvedPath)) {
    if (!fs.statSync(resolvedPath).isDirectory()) {
      throw new WorkspaceServiceError(`${resolvedPath} is not a directory`, 400);
    }
  } else {
    fs.mkdirSync(resolvedPath, { recursive: true });
  }

  prepareWorkspace(resolvedPath);

  const entry: WorkspaceEntry = {
    id: randomUUID(),
    path: resolvedPath,
    name: input.name?.trim() || path.basename(resolvedPath),
    lastOpenedAt: new Date().toISOString(),
    reminderTime: DEFAULT_REMINDER_TIME,
    lastReminderFiredDate: null,
  };
  registry.workspaces.push(entry);
  registry.activeWorkspaceId = entry.id;
  writeRegistry(registry, homeDir);
  return entry;
}

/**
 * Switches the active workspace among already-registered ones. Re-scaffolds
 * the target's `.jota/` dirs first, so a workspace folder that was copied
 * or moved without them self-heals on open (PLAN.md "Workspaces").
 */
export function openWorkspace(id: string, homeDir?: string): WorkspaceEntry {
  const registry = readRegistry(homeDir);
  const entry = registry.workspaces.find((w) => w.id === id);
  if (!entry) throw new WorkspaceServiceError(`no workspace with id ${id}`, 404);

  prepareWorkspace(entry.path);

  entry.lastOpenedAt = new Date().toISOString();
  registry.activeWorkspaceId = entry.id;
  writeRegistry(registry, homeDir);
  return entry;
}

/**
 * Un-registers a workspace only — never deletes its folder or contents
 * (PLAN.md: same as Obsidian's "Remove from list"). If it was the active
 * workspace, clears the active pointer rather than guessing a replacement.
 */
export function removeWorkspace(id: string, homeDir?: string): void {
  const registry = readRegistry(homeDir);
  const index = registry.workspaces.findIndex((w) => w.id === id);
  if (index === -1) throw new WorkspaceServiceError(`no workspace with id ${id}`, 404);

  registry.workspaces.splice(index, 1);
  if (registry.activeWorkspaceId === id) registry.activeWorkspaceId = null;
  if (registry.tabsByWorkspace) delete registry.tabsByWorkspace[id];
  if (registry.calendarFeeds) delete registry.calendarFeeds[id];
  writeRegistry(registry, homeDir);
}

export interface RenameWorkspaceInput {
  /** New display name; omitted/blank keeps the current one. */
  name?: string;
  /** New basename for the workspace folder, renamed in place (same parent
   * directory). Omitted/blank, or equal to the current basename, leaves the
   * folder where it is. */
  folderName?: string;
}

// Characters that can't appear in a folder name on at least one supported
// OS (Windows is the strictest), plus control characters. A name that is
// valid on Linux but not on Windows is still rejected, so a workspace synced
// between the two never ends up with an unrepresentable folder name.
const INVALID_FOLDER_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function validateFolderName(folderName: string): void {
  if (folderName === '.' || folderName === '..') throw new WorkspaceServiceError('folder name is not valid', 400);
  if (INVALID_FOLDER_CHARS.test(folderName)) {
    throw new WorkspaceServiceError('folder name can\'t contain any of < > : " / \\ | ? * or control characters', 400);
  }
  if (/[. ]$/.test(folderName)) throw new WorkspaceServiceError('folder name can\'t end with a dot or a space', 400);
  if (WINDOWS_RESERVED_NAMES.test(folderName)) throw new WorkspaceServiceError(`"${folderName}" is a reserved name`, 400);
}

/** Same folder on disk, regardless of how the paths are spelled — true for
 * a case-only rename (`Notes` → `notes`) on a case-insensitive filesystem,
 * where the target "already exists" because it *is* the source. */
function isSameDirectory(a: string, b: string): boolean {
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

/**
 * Renames a workspace's display name and/or its folder on disk. The folder
 * is renamed in place (same parent directory) and its registry entry's
 * `path` follows it; the id stays the same, so everything keyed by id (active
 * pointer, tabs, reminder/auto-sync settings) carries over untouched. Nothing
 * inside the folder stores its own absolute path — `.jota/` and `.git/` move
 * with it — so no content rewrite is needed.
 *
 * Runs under the old path's sync lock so it can't land mid WebDAV push/pull.
 * An MCP server already running against the old path (resolved once at its
 * startup) keeps pointing there until its host restarts it.
 */
export async function renameWorkspace(id: string, input: RenameWorkspaceInput, homeDir?: string): Promise<WorkspaceEntry> {
  const initial = findEntryOrThrow(id, readRegistry(homeDir));
  const oldPath = initial.path;

  return withSyncLock(oldPath, async () => {
    // Re-read inside the lock: the registry may have changed while queued.
    const registry = readRegistry(homeDir);
    const entry = findEntryOrThrow(id, registry);
    if (entry.path !== oldPath) throw new WorkspaceServiceError('workspace was changed by another request — try again', 409);

    const newName = input.name?.trim();
    const newFolderName = input.folderName?.trim();

    if (newFolderName && newFolderName !== path.basename(oldPath)) {
      validateFolderName(newFolderName);
      if (!fs.existsSync(oldPath)) throw new WorkspaceServiceError(`workspace folder ${oldPath} no longer exists`, 409);

      const newPath = path.join(path.dirname(oldPath), newFolderName);
      if (registry.workspaces.some((w) => w.id !== id && w.path === newPath)) {
        throw new WorkspaceServiceError(`${newPath} is already registered as another workspace`, 409);
      }
      if (fs.existsSync(newPath) && !isSameDirectory(oldPath, newPath)) {
        throw new WorkspaceServiceError(`${newPath} already exists`, 409);
      }

      try {
        fs.renameSync(oldPath, newPath);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          throw new WorkspaceServiceError(
            'couldn\'t rename the folder — it may be open in another program (a file manager, terminal, or an agent\'s MCP server); close it and try again',
            409,
          );
        }
        throw err;
      }
      entry.path = newPath;
    }

    if (newName) entry.name = newName;
    writeRegistry(registry, homeDir);
    return entry;
  });
}

function reminderSettingsOf(entry: WorkspaceEntry): ReminderSettings {
  const time = entry.reminderTime === undefined ? DEFAULT_REMINDER_TIME : entry.reminderTime;
  return { enabled: time !== null, time };
}

function findEntryOrThrow(id: string, registry: ReturnType<typeof readRegistry>): WorkspaceEntry {
  const entry = registry.workspaces.find((w) => w.id === id);
  if (!entry) throw new WorkspaceServiceError(`no workspace with id ${id}`, 404);
  return entry;
}

/** `DELETE /api/vault/sync` — resets the active workspace's sync provider
 * back to `{provider: 'none'}`, regardless of which one (git-remote or
 * webdav) was active. Provider-agnostic and just a registry mutation (no
 * git/WebDAV call of its own — there's nothing to "disconnect" on either
 * side, only the app's own record of which one it treats as active), so it
 * lives here rather than in either provider's own sync service. */
export function clearSyncProvider(homeDir?: string): WorkspaceSyncConfig {
  const active = getActiveWorkspaceOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const entry = findEntryOrThrow(active.id, registry);
  entry.sync = { provider: 'none' };
  writeRegistry(registry, homeDir);
  return entry.sync;
}

/** `GET /api/workspaces/active/reminder` — the active workspace's
 * daily-reminder time, PLAN.md "Daily reminder". */
export function getReminderSettings(homeDir?: string): ReminderSettings {
  return reminderSettingsOf(getActiveWorkspaceOrThrow(homeDir));
}

/** `PUT /api/workspaces/active/reminder`. `enabled: false` persists as
 * `reminderTime: null`; `enabled: true` with no `time` falls back to the
 * same default a newly-added workspace gets. */
export function setReminderSettings(settings: ReminderSettings, homeDir?: string): ReminderSettings {
  const active = getActiveWorkspaceOrThrow(homeDir);
  const registry = readRegistry(homeDir);
  const entry = findEntryOrThrow(active.id, registry);
  entry.reminderTime = settings.enabled ? (settings.time ?? DEFAULT_REMINDER_TIME) : null;
  writeRegistry(registry, homeDir);
  return reminderSettingsOf(entry);
}

/** Records that the daily reminder fired for a workspace on `date` (the
 * alert zone's YYYY-MM-DD), so a later tick the same day doesn't refire
 * (PLAN.md "Daily reminder"). Called by the alert scheduler on an actual
 * fire only, never on a skip. */
export function markReminderFiredFor(workspaceId: string, date: string, homeDir?: string): string {
  const registry = readRegistry(homeDir);
  const entry = findEntryOrThrow(workspaceId, registry);
  entry.lastReminderFiredDate = date;
  writeRegistry(registry, homeDir);
  return date;
}

/**
 * The app-wide UI language (PLAN.md "Localization") — one value for the
 * whole app, independent of which workspace is open, read by the client
 * (via `GET/PUT /api/preferences/language`) and by the alert texts.
 * `undefined` on the registry (never set, or a registry written before this
 * field existed) normalizes to `'en'`.
 */
export function getLanguagePreference(homeDir?: string): 'en' | 'vi' {
  return readRegistry(homeDir).language ?? 'en';
}

export function setLanguagePreference(language: 'en' | 'vi', homeDir?: string): 'en' | 'vi' {
  const registry = readRegistry(homeDir);
  registry.language = language;
  writeRegistry(registry, homeDir);
  return language;
}

/**
 * The app-wide UI color theme (PLAN.md "Theming") — same shape and reasoning
 * as `getLanguagePreference` above: one value for the whole app, read only
 * by the client. `undefined` normalizes to
 * `'light'`.
 */
export function getThemePreference(homeDir?: string): 'light' | 'dark' {
  return readRegistry(homeDir).theme ?? 'light';
}

export function setThemePreference(theme: 'light' | 'dark', homeDir?: string): 'light' | 'dark' {
  const registry = readRegistry(homeDir);
  registry.theme = theme;
  writeRegistry(registry, homeDir);
  return theme;
}

/**
 * The app-wide UI accent color palette (PLAN.md "Theming"). `undefined`
 * normalizes to `'default'` — the single accent color this app shipped
 * with before this preference existed, so an existing install's appearance
 * doesn't change on upgrade until the user opts into a different palette.
 */
export function getAccentPalettePreference(homeDir?: string): 'default' | 'green' | 'blue' | 'violet' {
  return readRegistry(homeDir).accentPalette ?? 'default';
}

export function setAccentPalettePreference(
  accentPalette: 'default' | 'green' | 'blue' | 'violet',
  homeDir?: string,
): 'default' | 'green' | 'blue' | 'violet' {
  const registry = readRegistry(homeDir);
  registry.accentPalette = accentPalette;
  writeRegistry(registry, homeDir);
  return accentPalette;
}

/**
 * CalendarPage's due/journal toggle (see PLAN.md "Frontend Calendar page")
 * — same shape and reasoning as `getAccentPalettePreference` above: one
 * value for the whole app, read only by the client. `undefined` normalizes
 * to `'due'`, the toggle's original default before this preference existed.
 */
export function getCalendarModePreference(homeDir?: string): 'due' | 'journal' {
  return readRegistry(homeDir).calendarMode ?? 'due';
}

export function setCalendarModePreference(calendarMode: 'due' | 'journal', homeDir?: string): 'due' | 'journal' {
  const registry = readRegistry(homeDir);
  registry.calendarMode = calendarMode;
  writeRegistry(registry, homeDir);
  return calendarMode;
}

/**
 * CalendarPage's month/year granularity (see PLAN.md "Frontend Calendar
 * page") — same shape and reasoning as `getCalendarModePreference` above.
 * `undefined` normalizes to `'month'`, the page's original default before
 * this preference existed.
 */
export function getCalendarGranularityPreference(homeDir?: string): 'month' | 'year' {
  return readRegistry(homeDir).calendarGranularity ?? 'month';
}

export function setCalendarGranularityPreference(
  calendarGranularity: 'month' | 'year',
  homeDir?: string,
): 'month' | 'year' {
  const registry = readRegistry(homeDir);
  registry.calendarGranularity = calendarGranularity;
  writeRegistry(registry, homeDir);
  return calendarGranularity;
}

/** Bounds for `autosaveIntervalSeconds` — shared with `routes/preferences.ts`'s
 * validation so the two never drift apart. 1s floor (anything shorter isn't
 * really a "pause before saving" any more); 300s (5min) ceiling, past which
 * this stops being autosave and starts being "did it even save".
 */
export const AUTOSAVE_INTERVAL_MIN_SECONDS = 1;
export const AUTOSAVE_INTERVAL_MAX_SECONDS = 300;

/**
 * The journal editor's autosave debounce, in seconds (PLAN.md "Journal
 * editor") — app-wide, not per-workspace, same shape and reasoning as
 * `getCalendarModePreference` above. `undefined` normalizes to `30`, this
 * preference's shipped default (previously a hardcoded 4-second constant).
 */
export function getAutosaveIntervalPreference(homeDir?: string): number {
  return readRegistry(homeDir).autosaveIntervalSeconds ?? 30;
}

export function setAutosaveIntervalPreference(autosaveIntervalSeconds: number, homeDir?: string): number {
  const registry = readRegistry(homeDir);
  registry.autosaveIntervalSeconds = autosaveIntervalSeconds;
  writeRegistry(registry, homeDir);
  return autosaveIntervalSeconds;
}

/**
 * Dashboard's "Pinned" section collapse state — app-wide, not per-workspace,
 * same shape and reasoning as `getCalendarModePreference` above. `undefined`
 * normalizes to `true`, the section's (formerly "Recent projects") original
 * default before this preference existed.
 */
export function getDashboardPinnedOpenPreference(homeDir?: string): boolean {
  return readRegistry(homeDir).dashboardPinnedOpen ?? true;
}

export function setDashboardPinnedOpenPreference(open: boolean, homeDir?: string): boolean {
  const registry = readRegistry(homeDir);
  registry.dashboardPinnedOpen = open;
  writeRegistry(registry, homeDir);
  return open;
}

/**
 * Dashboard quote picked via "Refresh" today (milestone 36) — app-wide,
 * same shape as the preferences above. `null` when never refreshed; the
 * client ignores a pick whose date/language isn't today's.
 */
export function getDailyQuotePreference(homeDir?: string): DailyQuotePick | null {
  return readRegistry(homeDir).dailyQuote ?? null;
}

export function setDailyQuotePreference(pick: DailyQuotePick | null, homeDir?: string): DailyQuotePick | null {
  const registry = readRegistry(homeDir);
  registry.dailyQuote = pick;
  writeRegistry(registry, homeDir);
  return pick;
}

/**
 * Project board's "Sort by priority" toggle — app-wide, not per-workspace,
 * same shape as the preferences above. `undefined` normalizes to `false`
 * (the board's original file/drag order).
 */
export function getProjectSortByPriorityPreference(homeDir?: string): boolean {
  return readRegistry(homeDir).projectSortByPriority ?? false;
}

export function setProjectSortByPriorityPreference(enabled: boolean, homeDir?: string): boolean {
  const registry = readRegistry(homeDir);
  registry.projectSortByPriority = enabled;
  writeRegistry(registry, homeDir);
  return enabled;
}

/**
 * Dashboard's group-filter selection — app-wide, not per-workspace, same
 * shape and reasoning as `getDashboardPinnedOpenPreference` above.
 * `undefined` normalizes to `[]` (no filter applied).
 */
export function getDashboardGroupFilterPreference(homeDir?: string): string[] {
  return readRegistry(homeDir).dashboardGroupFilter ?? [];
}

export function setDashboardGroupFilterPreference(groups: string[], homeDir?: string): string[] {
  const registry = readRegistry(homeDir);
  registry.dashboardGroupFilter = groups;
  writeRegistry(registry, homeDir);
  return groups;
}

/**
 * Dashboard's pinned-projects selection (replaces "Recent projects") —
 * app-wide, not per-workspace, same shape and reasoning as
 * `getDashboardGroupFilterPreference` above. `undefined` normalizes to `[]`
 * (nothing pinned).
 */
export function getPinnedProjectsPreference(homeDir?: string): string[] {
  return readRegistry(homeDir).pinnedProjectSlugs ?? [];
}

export function setPinnedProjectsPreference(slugs: string[], homeDir?: string): string[] {
  const registry = readRegistry(homeDir);
  registry.pinnedProjectSlugs = slugs;
  writeRegistry(registry, homeDir);
  return slugs;
}

/** Dashboard's pinned-notes selection — same shape and reasoning as
 * `getPinnedProjectsPreference` above, for note slugs. */
export function getPinnedNotesPreference(homeDir?: string): string[] {
  return readRegistry(homeDir).pinnedNoteSlugs ?? [];
}

/**
 * `NoteBodyEditor`'s Edit/Preview toggle — app-wide, not per-note, same
 * shape and reasoning as `getCalendarModePreference` above. `undefined`
 * normalizes to `'edit'`, what every note already opened in before this
 * preference existed.
 */
export function getNoteViewModePreference(homeDir?: string): 'edit' | 'preview' {
  return readRegistry(homeDir).noteViewMode ?? 'edit';
}

export function setNoteViewModePreference(noteViewMode: 'edit' | 'preview', homeDir?: string): 'edit' | 'preview' {
  const registry = readRegistry(homeDir);
  registry.noteViewMode = noteViewMode;
  writeRegistry(registry, homeDir);
  return noteViewMode;
}

export function setPinnedNotesPreference(slugs: string[], homeDir?: string): string[] {
  const registry = readRegistry(homeDir);
  registry.pinnedNoteSlugs = slugs;
  writeRegistry(registry, homeDir);
  return slugs;
}

/**
 * Dashboard weather widget's location — app-wide, same reasoning as
 * `getNoteViewModePreference` above. `null` means no location set (the
 * Dashboard shows the plane mascot instead of a weather icon).
 */
export function getWeatherLocationPreference(homeDir?: string): WeatherLocation | null {
  return readRegistry(homeDir).weatherLocation ?? null;
}

export function setWeatherLocationPreference(location: WeatherLocation | null, homeDir?: string): WeatherLocation | null {
  const registry = readRegistry(homeDir);
  registry.weatherLocation = location;
  writeRegistry(registry, homeDir);
  return location;
}

/** Weather widget's temperature unit — app-wide, same shape and reasoning
 * as `getNoteViewModePreference` above. `undefined` normalizes to
 * `'celsius'`, what the widget showed before this preference existed. */
export function getTemperatureUnitPreference(homeDir?: string): 'celsius' | 'fahrenheit' {
  return readRegistry(homeDir).temperatureUnit ?? 'celsius';
}

export function setTemperatureUnitPreference(
  temperatureUnit: 'celsius' | 'fahrenheit',
  homeDir?: string,
): 'celsius' | 'fahrenheit' {
  const registry = readRegistry(homeDir);
  registry.temperatureUnit = temperatureUnit;
  writeRegistry(registry, homeDir);
  return temperatureUnit;
}

export type { WeatherLocation, WorkspaceEntry };

/**
 * Open tabs (milestone 38) for the active workspace — an app-wide preference
 * keyed by workspace id, same storage choice as the pins. `tabs` is `null`
 * until the workspace has ever saved a tab set; the client then starts with a
 * single Dashboard tab. `workspaceId` is returned so the client can tell when
 * the active workspace changed underneath it.
 */
export function getTabsPreference(homeDir?: string): { workspaceId: string | null; tabs: TabsState | null } {
  const registry = readRegistry(homeDir);
  const workspaceId = getActiveWorkspace(homeDir)?.id ?? null;
  return { workspaceId, tabs: (workspaceId && registry.tabsByWorkspace?.[workspaceId]) || null };
}

/** Saves `tabs` for `workspaceId` (the one the client loaded them for, not
 * necessarily still the active one — a late write after a switch must never
 * land on the new workspace). Ignored for a workspace no longer registered. */
export function setTabsPreference(workspaceId: string, tabs: TabsState, homeDir?: string): TabsState {
  const registry = readRegistry(homeDir);
  if (!registry.workspaces.some((w) => w.id === workspaceId)) return tabs;
  registry.tabsByWorkspace = { ...registry.tabsByWorkspace, [workspaceId]: tabs };
  writeRegistry(registry, homeDir);
  return tabs;
}
