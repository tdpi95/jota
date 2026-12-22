// Thin typed fetch wrappers over the REST API (PLAN.md "Routes"). One
// function per endpoint the frontend actually calls — no generic
// request-builder abstraction, there just aren't enough endpoints yet to
// earn one. Every mutating call returns the same structured object the
// service layer produced (never re-fetches to "confirm"), matching the
// backend's own write-path contract.

import type {
  TabsState,
  Today,
  ActivityActor,
  ActivityResult,
  AutoSyncStatus,
  CalendarDay,
  ChecklistItem,
  HistoryCommit,
  IndexedNote,
  IndexedTask,
  JournalEntry,
  JournalEntryFull,
  JournalEntrySummary,
  Memory,
  MemoryListItem,
  MemoryType,
  Note,
  ProjectSummary,
  PullResult,
  SearchContentType,
  SearchResult,
  SyncStatus,
  Task,
  TaskPriority,
  TaskStatus,
  WebDavConflictDetail,
  WebDavFileVersion,
  WebDavResolution,
  WebDavStatus,
  WebDavSyncResult,
  WebDavTestResult,
  Workspace,
  WorkspaceSyncConfig,
  Inbox,
  Habit,
  Schedule,
  CalendarFeed,
} from '../types';
import { flushPendingSaves, getWindowWorkspace, setWindowWorkspace } from '../lib/workspaceScope';
import { askConflict, type Values } from '../lib/conflicts';
import type { LinkRef, ResolvedLink } from '../lib/wikilinks';
import type { AccentPalette, ThemeMode } from '../lib/theme';
import type { TemperatureUnit, WeatherLocation } from '../lib/weather';

class ApiError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code?: string,
    /** Fields changed elsewhere since the edit began (milestone 22). */
    public conflict?: { fields: string[]; current: Values },
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const signedOutListeners = new Set<() => void>();
/** Called when the server says this session has ended (milestone 51). */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener);
  return () => signedOutListeners.delete(listener);
}

/** `fetch` for `/api`, naming the workspace this window is on (milestone
 * 50). If it's gone from the list (removed in another window), starts over
 * on the one opened last. */
async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const workspaceId = getWindowWorkspace();
  const headers = new Headers(init?.headers);
  if (workspaceId) headers.set('X-Jota-Workspace', workspaceId);
  const res = await fetch(`/api${path}`, { ...init, headers });
  if (res.status === 401 && !path.startsWith('/auth/')) signedOutListeners.forEach((listener) => listener());
  if (res.status === 404 && workspaceId && workspaceId === getWindowWorkspace()) {
    const body = await res.clone().json().catch(() => ({}));
    if (body.code === 'unknown-workspace') {
      setWindowWorkspace(null);
      window.location.reload();
    }
  }
  return res;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(typeof body.error === 'string' ? body.error : `request failed (${res.status})`, res.status, typeof body.code === 'string' ? body.code : undefined, Array.isArray(body.fields) ? { fields: body.fields, current: body.current } : undefined);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

/** Sends an edit with the values it started from (`base`). If a field also
 * changed elsewhere, asks which version to keep and sends it again; the
 * other fields are saved either way. */
async function saveEdit<I extends { base?: Values }, R>(input: I, send: (input: I) => Promise<R>): Promise<R> {
  try {
    return await send(input);
  } catch (err) {
    if (!(err instanceof ApiError) || !err.conflict) throw err;
    const { fields, current } = err.conflict;
    const values = input as Values;
    const keepMine = await askConflict(fields.map((field) => ({ field, mine: values[field], theirs: current[field] })));
    if (keepMine === null) throw err;
    const theirs = Object.fromEntries(fields.map((field) => [field, current[field]]));
    return saveEdit({ ...input, ...(keepMine ? {} : theirs), base: { ...input.base, ...theirs } }, send);
  }
}

// --- Workspace ---

/** The workspace this window is on. A window that hasn't chosen one yet
 * gets the last opened, and stays on it from then on. */
export async function getActiveWorkspace(): Promise<{ workspace: Workspace | null }> {
  const result = await request<{ workspace: Workspace | null }>('/workspaces/active');
  if (!getWindowWorkspace() && result.workspace) setWindowWorkspace(result.workspace.id);
  return result;
}

function moveWindowTo(result: { workspace: Workspace }): { workspace: Workspace } {
  setWindowWorkspace(result.workspace.id);
  return result;
}

/** Every registered workspace — backs `WorkspaceSwitcher` and the Settings
 * page's workspace list (milestone 16). */
export function listWorkspaces(): Promise<{ workspaces: Workspace[] }> {
  return request('/workspaces');
}

/** Registers (or, if already registered, just re-activates) a folder as a
 * workspace — `path` is typed or comes from the in-app folder browser. */
export async function addWorkspace(input: { path?: string; name?: string }): Promise<{ workspace: Workspace }> {
  await flushPendingSaves();
  return request<{ workspace: Workspace }>('/workspaces', { method: 'POST', body: JSON.stringify(input) }).then(moveWindowTo);
}

export async function openWorkspace(id: string): Promise<{ workspace: Workspace }> {
  await flushPendingSaves();
  return request<{ workspace: Workspace }>(`/workspaces/${encodeURIComponent(id)}/open`, { method: 'POST' }).then(moveWindowTo);
}

/** Renames a workspace's display name and/or its folder on disk (in place,
 * same parent directory). The id is unchanged; `path` in the result is the
 * new location. */
export function renameWorkspace(id: string, input: { name?: string; folderName?: string }): Promise<{ workspace: Workspace }> {
  return request(`/workspaces/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

/** Un-registers a workspace only — never touches its folder (PLAN.md). */
export async function removeWorkspace(id: string): Promise<void> {
  await request<void>(`/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (getWindowWorkspace() === id) setWindowWorkspace(null);
}

// --- Projects ---

export function listProjects(): Promise<{ projects: ProjectSummary[] }> {
  return request('/projects');
}

export function getProject(slug: string): Promise<{ project: ProjectSummary }> {
  return request(`/projects/${encodeURIComponent(slug)}`);
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  /** Left out or blank falls back to "Default". */
  group?: string;
  color?: string;
}

export function createProject(input: CreateProjectInput): Promise<{ project: ProjectSummary }> {
  return request('/projects', { method: 'POST', body: JSON.stringify(input) });
}

export interface UpdateProjectInput {
  /** The fields' values when editing began, so only a field changed on both
   * sides is refused. Left out, this edit wins. */
  base?: Values;
  name?: string;
  description?: string;
  /** Blank (not just left out) resets to "Default". */
  group?: string;
  color?: string;
  archived?: boolean;
  /** `undefined` leaves it untouched, a path sets/replaces it, `null` clears
   * it back to the plain color swatch (milestone 27). */
  profileImage?: string | null;
}

export function updateProject(slug: string, input: UpdateProjectInput): Promise<{ project: ProjectSummary }> {
  return saveEdit(input, (body) => request(`/projects/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) }));
}

export function deleteProject(slug: string): Promise<void> {
  return request(`/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' });
}

// --- Tasks ---

export interface CreateTaskInput {
  text: string;
  due?: string | null;
  priority?: TaskPriority | null;
  /** `YYYY-MM-DDTHH:MM`, local time. */
  remind?: string | null;
  /** Recurrence rule, e.g. `2 weeks`; `null` stops it. */
  every?: string | null;
  tags?: string[];
  description?: string | null;
  checklist?: ChecklistItem[];
}

export function createTask(slug: string, input: CreateTaskInput): Promise<{ task: Task }> {
  return request(`/projects/${encodeURIComponent(slug)}/tasks`, { method: 'POST', body: JSON.stringify(input) });
}

export interface UpdateTaskInput {
  /** The fields' values when editing began, so only a field changed on both
   * sides is refused. Left out, this edit wins. */
  base?: Values;
  text?: string;
  description?: string | null;
  due?: string | null;
  /** `null` clears the priority. */
  priority?: TaskPriority | null;
  /** `null` clears the reminder. */
  remind?: string | null;
  /** Recurrence rule, e.g. `2 weeks`; `null` stops it. */
  every?: string | null;
  tags?: string[];
  /** Full replacement of the task's checklist (sub-tasks), same
   * full-replace-on-provide convention as `tags`. */
  checklist?: ChecklistItem[];
  status?: TaskStatus;
  /** Drag-and-drop reorder within the Kanban columns: `undefined` leaves
   * position untouched, `null` moves to the front of the project file,
   * a task id moves it to immediately after that task. */
  afterTaskId?: string | null;
}

export function updateTask(slug: string, taskId: string, input: UpdateTaskInput): Promise<{ task: Task }> {
  return saveEdit(input, (body) =>
    request(`/projects/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(taskId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  );
}

/** Moves a task to another project (milestone 47, sorting the inbox). */
export function moveTask(slug: string, taskId: string, toProject: string): Promise<{ task: Task; projectSlug: string }> {
  return request(`/projects/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(taskId)}/move`, {
    method: 'POST',
    body: JSON.stringify({ toProject }),
  });
}

/** Calendar events between two days, inclusive (milestone 49). */
export function getSchedule(from: string, to: string): Promise<Schedule> {
  return request(`/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
}

export function listCalendarFeeds(): Promise<{ feeds: CalendarFeed[] }> {
  return request('/schedule/feeds');
}

export function addCalendarFeed(input: { url: string; name?: string }): Promise<{ feed: CalendarFeed }> {
  return request('/schedule/feeds', { method: 'POST', body: JSON.stringify(input) });
}

export function refreshCalendarFeeds(): Promise<{ feeds: CalendarFeed[] }> {
  return request('/schedule/feeds/refresh', { method: 'POST' });
}

export function removeCalendarFeed(id: string): Promise<void> {
  return request(`/schedule/feeds/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Habits with their streaks as of `date` (milestone 48). */
export function getHabits(date: string): Promise<{ habits: Habit[] }> {
  return request(`/habits?date=${encodeURIComponent(date)}`);
}

/** The inbox's open tasks (milestone 47); empty before the first capture. */
export function getInbox(): Promise<Inbox> {
  return request('/inbox');
}

export function deleteTask(slug: string, taskId: string): Promise<void> {
  return request(`/projects/${encodeURIComponent(slug)}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
}

export function searchTasks(q: string): Promise<{ tasks: IndexedTask[] }> {
  return request(`/tasks/search?q=${encodeURIComponent(q)}`);
}

/** Not-done tasks across every project, due-soonest-first — backs the
 * Dashboard's Today/Overdue/This-week buckets. */
export function getOpenTasks(): Promise<{ tasks: IndexedTask[] }> {
  return request('/tasks/open');
}

/** The day briefing for the Dashboard's plan card (milestone 45). `date` is
 * the browser's own today, so the card and the task buckets agree. */
export function getToday(date: string): Promise<Today> {
  return request(`/today?date=${encodeURIComponent(date)}`);
}

// --- Calendar ---

/** Sparse per-day marks for one month (`month` zero-padded "01"-"12") —
 * backs `CalendarSidebar`. */
export function getCalendarMonth(year: string, month: string): Promise<{ days: CalendarDay[] }> {
  return request(`/calendar/${encodeURIComponent(year)}/${encodeURIComponent(month)}`);
}

// --- Journal ---

export function listJournalYear(year: string): Promise<{ entries: JournalEntrySummary[] }> {
  return request(`/journal/${encodeURIComponent(year)}`);
}

/** Same year, body text included — backs CalendarPage's "show all journal
 * entries" list. Heavier than `listJournalYear` (reads every file in the
 * year off disk), so only fetch this when that list is actually open. */
export function listJournalYearFull(year: string): Promise<{ entries: JournalEntryFull[] }> {
  return request(`/journal/${encodeURIComponent(year)}/full`);
}

export function getJournalEntry(year: string, date: string): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}`);
}

/** A journal file's exact text, unparsed — same purpose as `getNoteRaw`. */
export function getJournalRaw(year: string, date: string): Promise<{ content: string }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}/raw`);
}

export function putJournalRaw(year: string, date: string, content: string): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}/raw`, { method: 'PUT', body: JSON.stringify({ content }) });
}

export interface PutJournalInput {
  /** The fields' values when editing began, so only a field changed on both
   * sides is refused. Left out, this edit wins. */
  base?: Values;
  tags?: string[];
  linkedTasks?: string[];
  body?: string;
}

export function putJournalEntry(year: string, date: string, input: PutJournalInput): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

/** Appends `text` as a new paragraph to the day's body (creating the file if
 * needed); a no-op if the body already contains it. Backs the Dashboard
 * quote's "Save to journal" button. */
export function appendToJournal(year: string, date: string, text: string): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}/append`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export function linkTaskToJournal(year: string, date: string, taskId: string): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}/links/${encodeURIComponent(taskId)}`, {
    method: 'POST',
  });
}

export function unlinkTaskFromJournal(year: string, date: string, taskId: string): Promise<{ entry: JournalEntry }> {
  return request(`/journal/${encodeURIComponent(year)}/${encodeURIComponent(date)}/links/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
  });
}

// --- Notes ---

/** Every note's metadata (no body), most-recently-updated first — or, with
 * `q`, a substring search over title/tags only (never body text, which the
 * index never caches). */
export function listNotes(q?: string): Promise<{ notes: IndexedNote[] }> {
  return request(`/notes${q ? `?q=${encodeURIComponent(q)}` : ''}`);
}

export function getNote(slug: string): Promise<{ note: Note }> {
  return request(`/notes/${encodeURIComponent(slug)}`);
}

export interface CreateNoteInput {
  title: string;
  tags?: string[];
  body?: string;
}

export function createNote(input: CreateNoteInput): Promise<{ note: Note }> {
  return request('/notes', { method: 'POST', body: JSON.stringify(input) });
}

export interface UpdateNoteInput {
  /** The fields' values when editing began, so only a field changed on both
   * sides is refused. Left out, this edit wins. */
  base?: Values;
  title?: string;
  tags?: string[];
  body?: string;
  /** Renames the note's filename/slug — see server/src/services/notes.ts's
   * `UpdateNoteInput.newSlug` doc. Rejects (409) rather than auto-suffixing
   * if a note with that filename already exists. */
  newSlug?: string;
}

export function updateNote(slug: string, input: UpdateNoteInput): Promise<{ note: Note }> {
  return request(`/notes/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

/** A note file's exact text, unparsed — for fixing one whose frontmatter
 * can't be parsed (`getNote` answers 422). */
export function getNoteRaw(slug: string): Promise<{ content: string }> {
  return request(`/notes/${encodeURIComponent(slug)}/raw`);
}

/** Writes the fixed text verbatim; 422 (nothing written) if it still doesn't parse. */
export function putNoteRaw(slug: string, content: string): Promise<{ note: Note }> {
  return request(`/notes/${encodeURIComponent(slug)}/raw`, { method: 'PUT', body: JSON.stringify({ content }) });
}

export function deleteNote(slug: string): Promise<void> {
  return request(`/notes/${encodeURIComponent(slug)}`, { method: 'DELETE' });
}

// --- Memory (milestone 44) ---

export function listMemories(): Promise<{ memories: MemoryListItem[] }> {
  return request('/memory');
}

export interface MemoryInput {
  /** The fields' values when editing began, so only a field changed on both
   * sides is refused. Left out, this edit wins. */
  base?: Values;
  type?: MemoryType;
  description?: string;
  body?: string;
  tags?: string[];
  validUntil?: string | null;
  supersedes?: string | null;
}

/** 409 with `related` when memories that look like the same fact exist —
 * returned, not thrown, so the form can show them; `force` writes anyway. */
export async function createMemory(
  input: MemoryInput & { force?: boolean },
): Promise<{ memory: Memory; related?: undefined } | { memory?: undefined; related: MemoryListItem[]; error: string }> {
  const res = await apiFetch('/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && Array.isArray(body.related)) return { related: body.related, error: body.error };
  if (!res.ok) throw new ApiError(typeof body.error === 'string' ? body.error : `request failed (${res.status})`, res.status);
  return body;
}

export function updateMemory(slug: string, input: MemoryInput): Promise<{ memory: Memory }> {
  return saveEdit(input, (body) => request(`/memory/${encodeURIComponent(slug)}`, { method: 'PATCH', body: JSON.stringify(body) }));
}

export function deleteMemory(slug: string): Promise<void> {
  return request(`/memory/${encodeURIComponent(slug)}`, { method: 'DELETE' });
}

export function approveMemory(slug: string): Promise<{ memory: Memory | null }> {
  return request(`/memory/${encodeURIComponent(slug)}/approve`, { method: 'POST' });
}

export function rejectMemory(slug: string): Promise<void> {
  return request(`/memory/${encodeURIComponent(slug)}/reject`, { method: 'POST' });
}

/** Projects agents never see over MCP (the #private tag works on top). */
export function getMcpPrivacy(): Promise<{ excludedProjects: string[] }> {
  return request('/workspaces/active/mcp-privacy');
}

export function setMcpPrivacy(excludedProjects: string[]): Promise<{ excludedProjects: string[] }> {
  return request('/workspaces/active/mcp-privacy', { method: 'PUT', body: JSON.stringify({ excludedProjects }) });
}

// --- Vault history/backup (`HistoryPanel`, milestone 15) ---

/** Recent commits touching the workspace, or (when `path` is given, relative
 * to the workspace root, e.g. `projects/website-redesign.md`) just that
 * file — most recent first. */
export function getVaultHistory(opts: { path?: string; limit?: number } = {}): Promise<{ history: HistoryCommit[] }> {
  const params = new URLSearchParams();
  if (opts.path) params.set('path', opts.path);
  if (opts.limit) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return request(`/vault/history${qs ? `?${qs}` : ''}`);
}

/** The activity feed (milestone 46). `since` is an ISO time. */
export function getActivity(opts: { since?: string; actor?: ActivityActor; client?: string; limit?: number } = {}): Promise<ActivityResult> {
  const params = new URLSearchParams();
  if (opts.since) params.set('since', opts.since);
  if (opts.actor) params.set('actor', opts.actor);
  if (opts.client) params.set('client', opts.client);
  if (opts.limit !== undefined) params.set('limit', String(opts.limit));
  const query = params.toString();
  return request(`/vault/activity${query ? `?${query}` : ''}`);
}

export function getVaultDiff(commit: string): Promise<{ diff: string }> {
  return request(`/vault/diff/${encodeURIComponent(commit)}`);
}

/** `git revert --no-edit <commit>` — a new undo commit, not a rewrite of
 * history, so it's safe even with later commits already on top. */
export function revertVaultCommit(commit: string): Promise<{ commit: HistoryCommit }> {
  return request(`/vault/revert/${encodeURIComponent(commit)}`, { method: 'POST' });
}

/** The workspace's current git commit hash — polled by `VaultChangePoller`
 * to auto-refresh the UI after a change made outside the client's own
 * mutations (an MCP agent, most notably, but also a hand-edit + commit or a
 * `git pull`). */
export function getVaultHead(): Promise<{ hash: string | null; syncedAt: string | null }> {
  return request('/vault/head');
}

// --- Remote sync (Settings page's Sync panel, milestone 16) ---

export function getSyncRemote(): Promise<{ sync: WorkspaceSyncConfig }> {
  return request('/vault/git/remote');
}

export function setSyncRemote(url: string): Promise<{ sync: WorkspaceSyncConfig }> {
  return request('/vault/git/remote', { method: 'PUT', body: JSON.stringify({ url }) });
}

export function pushVault(): Promise<{ ok: true }> {
  return request('/vault/git/push', { method: 'POST' });
}

export function pullVault(): Promise<PullResult> {
  return request('/vault/git/pull', { method: 'POST' });
}

export function getSyncStatus(): Promise<SyncStatus> {
  return request('/vault/git/status');
}

// --- WebDAV sync (Settings page's Sync panel, milestone 29) — additive
// alongside git-remote above; only one provider is active per workspace at
// a time (PLAN.md), whichever one's `config`/`remote` endpoint was called
// last. ---

export function getWebdavConfig(): Promise<{ sync: WorkspaceSyncConfig }> {
  return request('/vault/webdav/config');
}

export function setWebdavConfig(input: { url: string; username: string; password: string }): Promise<{ sync: WorkspaceSyncConfig }> {
  return request('/vault/webdav/config', { method: 'PUT', body: JSON.stringify(input) });
}

/** Tests the given credentials directly — not necessarily the saved config,
 * and not tied to any workspace — so the "Test connection" button works
 * against whatever's currently typed into the form, before ever saving it. */
export function testWebdavConnection(input: { url: string; username: string; password: string }): Promise<WebDavTestResult> {
  return request('/vault/webdav/test', { method: 'POST', body: JSON.stringify(input) });
}

export function pushWebdav(): Promise<WebDavSyncResult> {
  return request('/vault/webdav/push', { method: 'POST' });
}

export function pullWebdav(): Promise<WebDavSyncResult> {
  return request('/vault/webdav/pull', { method: 'POST' });
}

export function getWebdavStatus(): Promise<WebDavStatus> {
  return request('/vault/webdav/status');
}

export function getWebdavConflict(path: string): Promise<WebDavConflictDetail> {
  return request(`/vault/webdav/conflict?path=${encodeURIComponent(path)}`);
}

/** `expected` is the conflict's `version` as it was read — the server
 * refuses (409) if either side changed since, instead of overwriting it. */
export function resolveWebdavConflict(input: { path: string; resolution: WebDavResolution; expected: WebDavFileVersion }): Promise<{ localChanged: boolean }> {
  return request('/vault/webdav/conflict/resolve', {
    method: 'POST',
    body: JSON.stringify({ path: input.path, ...input.resolution, expected: input.expected }),
  });
}

/** Auto sync (PLAN.md "Auto sync") — provider-agnostic, like disconnect
 * below: the server's scheduler syncs whichever provider is active. */
export function getAutoSync(): Promise<AutoSyncStatus> {
  return request('/vault/auto-sync');
}

export function setAutoSync(intervalMinutes: number | null): Promise<AutoSyncStatus> {
  return request('/vault/auto-sync', { method: 'PUT', body: JSON.stringify({ intervalMinutes }) });
}

/** Provider-agnostic "disconnect" — resets the active workspace's sync
 * provider back to `{provider: 'none'}` regardless of which one was active. */
export function clearSyncProvider(): Promise<{ sync: WorkspaceSyncConfig }> {
  return request('/vault/sync', { method: 'DELETE' });
}

// --- Preferences ---

// App-wide UI language (PLAN.md "Localization") — a plain preference, not
// an OS-level API.
export function getLanguagePreference(): Promise<{ language: 'en' | 'vi' }> {
  return request('/preferences/language');
}

export function setLanguagePreference(language: 'en' | 'vi'): Promise<{ language: 'en' | 'vi' }> {
  return request('/preferences/language', { method: 'PUT', body: JSON.stringify({ language }) });
}

// App-wide UI theme + accent palette (PLAN.md "Theming") — same reasoning
// as language above: plain preferences.
export function getThemePreference(): Promise<{ theme: ThemeMode }> {
  return request('/preferences/theme');
}

export function setThemePreference(theme: ThemeMode): Promise<{ theme: ThemeMode }> {
  return request('/preferences/theme', { method: 'PUT', body: JSON.stringify({ theme }) });
}

export function getAccentPalettePreference(): Promise<{ accentPalette: AccentPalette }> {
  return request('/preferences/accent-palette');
}

export function setAccentPalettePreference(accentPalette: AccentPalette): Promise<{ accentPalette: AccentPalette }> {
  return request('/preferences/accent-palette', { method: 'PUT', body: JSON.stringify({ accentPalette }) });
}

// CalendarPage's due/journal toggle — same reasoning as language/theme
// above: a plain preference.
export function getCalendarModePreference(): Promise<{ calendarMode: 'due' | 'journal' }> {
  return request('/preferences/calendar-mode');
}

export function setCalendarModePreference(calendarMode: 'due' | 'journal'): Promise<{ calendarMode: 'due' | 'journal' }> {
  return request('/preferences/calendar-mode', { method: 'PUT', body: JSON.stringify({ calendarMode }) });
}

// CalendarPage's month/year granularity — same reasoning as calendar-mode
// above.
export function getCalendarGranularityPreference(): Promise<{ calendarGranularity: 'month' | 'year' }> {
  return request('/preferences/calendar-granularity');
}

export function setCalendarGranularityPreference(calendarGranularity: 'month' | 'year'): Promise<{ calendarGranularity: 'month' | 'year' }> {
  return request('/preferences/calendar-granularity', { method: 'PUT', body: JSON.stringify({ calendarGranularity }) });
}

// Journal editor's autosave debounce, in seconds (PLAN.md "Journal editor")
// — same shape as calendar-granularity above.
export function getAutosaveIntervalPreference(): Promise<{ autosaveIntervalSeconds: number }> {
  return request('/preferences/autosave-interval');
}

// NoteBodyEditor's Edit/Preview toggle — same shape as calendar-mode above.
export function getNoteViewModePreference(): Promise<{ noteViewMode: 'edit' | 'preview' }> {
  return request('/preferences/note-view-mode');
}

export function setNoteViewModePreference(noteViewMode: 'edit' | 'preview'): Promise<{ noteViewMode: 'edit' | 'preview' }> {
  return request('/preferences/note-view-mode', { method: 'PUT', body: JSON.stringify({ noteViewMode }) });
}

// Dashboard's "Pinned" section collapse state — same shape as
// calendar-mode above.
export function getDashboardPinnedOpenPreference(): Promise<{ open: boolean }> {
  return request('/preferences/dashboard-pinned-open');
}

export function setDashboardPinnedOpenPreference(open: boolean): Promise<{ open: boolean }> {
  return request('/preferences/dashboard-pinned-open', { method: 'PUT', body: JSON.stringify({ open }) });
}

// Dashboard quote picked via "Refresh" today (milestone 36) — `null` when
// never refreshed, or cleared.
export interface DailyQuotePick {
  date: string;
  language: string;
  index: number;
}

export function getDailyQuotePreference(): Promise<{ pick: DailyQuotePick | null }> {
  return request('/preferences/daily-quote');
}

export function setDailyQuotePreference(pick: DailyQuotePick | null): Promise<{ pick: DailyQuotePick | null }> {
  return request('/preferences/daily-quote', { method: 'PUT', body: JSON.stringify({ pick }) });
}

// Project board's "Sort by priority" toggle — same shape as
// dashboard-pinned-open above.
export function getProjectSortByPriorityPreference(): Promise<{ enabled: boolean }> {
  return request('/preferences/project-sort-by-priority');
}

export function setProjectSortByPriorityPreference(enabled: boolean): Promise<{ enabled: boolean }> {
  return request('/preferences/project-sort-by-priority', { method: 'PUT', body: JSON.stringify({ enabled }) });
}

// Dashboard's group-filter selection (milestone 26 follow-up) — same shape
// as dashboard-pinned-open above.
export function getDashboardGroupFilterPreference(): Promise<{ groups: string[] }> {
  return request('/preferences/dashboard-group-filter');
}

export function setDashboardGroupFilterPreference(groups: string[]): Promise<{ groups: string[] }> {
  return request('/preferences/dashboard-group-filter', { method: 'PUT', body: JSON.stringify({ groups }) });
}

// Dashboard's pinned-projects/pinned-notes selections (replaces "Recent
// projects") — same shape as dashboard-group-filter above.
export function getPinnedProjectsPreference(): Promise<{ slugs: string[] }> {
  return request('/preferences/pinned-projects');
}

export function setPinnedProjectsPreference(slugs: string[]): Promise<{ slugs: string[] }> {
  return request('/preferences/pinned-projects', { method: 'PUT', body: JSON.stringify({ slugs }) });
}

export function getPinnedNotesPreference(): Promise<{ slugs: string[] }> {
  return request('/preferences/pinned-notes');
}

export function setPinnedNotesPreference(slugs: string[]): Promise<{ slugs: string[] }> {
  return request('/preferences/pinned-notes', { method: 'PUT', body: JSON.stringify({ slugs }) });
}

// Open tabs (milestone 38), per workspace. `workspaceId` says which one the
// tabs belong to; the PUT names it explicitly so a save landing after a
// workspace switch can't overwrite the new workspace's tabs.
export function getTabsPreference(): Promise<{ workspaceId: string | null; tabs: TabsState | null }> {
  return request('/preferences/tabs');
}

export function setTabsPreference(workspaceId: string, state: TabsState): Promise<TabsState> {
  return request('/preferences/tabs', { method: 'PUT', body: JSON.stringify({ workspaceId, ...state }) });
}

// Dashboard weather widget's location — app-wide preference, picked in
// Settings via Nominatim (lib/weather.ts); `null` means none set.
export function getWeatherLocationPreference(): Promise<{ location: WeatherLocation | null }> {
  return request('/preferences/weather-location');
}

export function setWeatherLocationPreference(location: WeatherLocation | null): Promise<{ location: WeatherLocation | null }> {
  return request('/preferences/weather-location', { method: 'PUT', body: JSON.stringify({ location }) });
}

export function getTemperatureUnitPreference(): Promise<{ temperatureUnit: TemperatureUnit }> {
  return request('/preferences/temperature-unit');
}

export function setTemperatureUnitPreference(temperatureUnit: TemperatureUnit): Promise<{ temperatureUnit: TemperatureUnit }> {
  return request('/preferences/temperature-unit', { method: 'PUT', body: JSON.stringify({ temperatureUnit }) });
}

export function setAutosaveIntervalPreference(autosaveIntervalSeconds: number): Promise<{ autosaveIntervalSeconds: number }> {
  return request('/preferences/autosave-interval', { method: 'PUT', body: JSON.stringify({ autosaveIntervalSeconds }) });
}

// --- System (Settings' git-notice + Agent access section) ---

/** Whether the `git` CLI is available on this machine — undo history and
 * remote sync both depend on it. */
export function checkGitAvailable(): Promise<{ available: boolean }> {
  return request('/system/git-available');
}

/** How to launch this app's own standalone MCP server entrypoint, for
 * building copy-pasteable agent config snippets. `args` is already
 * complete (includes the entrypoint path, or — for a packaged Linux
 * AppImage, where that path isn't stable across restarts — just a
 * relaunch flag) — the full invocation is exactly `command` then `args`,
 * nothing else to append, and no extra env is needed (the AppImage case
 * runs Chromium headless via argv instead, milestone 18 part 39). See
 * server/src/lib/mcpInfo.ts. */
export function getMcpInfo(): Promise<{ command: string; args: string[] }> {
  return request('/system/mcp-info');
}

// --- Local mode (milestone 41, PLAN.md "Local mode") ---

export interface SystemInfo {
  app: 'jota';
  version: string;
  mode: 'local' | 'server';
  platform: string;
  /** Folder browser, open-in-OS and the Run-at-login toggle exist. */
  localFeatures: boolean;
}

export function getSystemInfo(): Promise<SystemInfo> {
  return request('/system/info');
}

export interface DirListing {
  path: string;
  parent: string | null;
  home: string;
  roots: string[];
  entries: { name: string; path: string }[];
}

/** Subfolders of `path` (default: the home folder) — the in-app folder browser. */
export function listDirs(path?: string): Promise<DirListing> {
  return request(`/fs/dirs${path ? `?path=${encodeURIComponent(path)}` : ''}`);
}

export function createDir(parent: string, name: string): Promise<{ path: string }> {
  return request('/fs/dirs', { method: 'POST', body: JSON.stringify({ parent, name }) });
}

/** Opens a registered workspace folder or an `attachments/<folder>/<file>`
 * path with the OS's default app. Local mode only. */
export function openInOs(target: 'workspace' | 'attachment', path: string): Promise<{ opened: boolean }> {
  return request('/system/open', { method: 'POST', body: JSON.stringify({ target, path }) });
}

export interface LoginServiceState {
  available: boolean;
  installed: boolean;
  reason: string | null;
}

export function getLoginService(): Promise<LoginServiceState> {
  return request('/system/login-service');
}

export function setLoginService(enabled: boolean): Promise<LoginServiceState> {
  return request('/system/login-service', { method: 'PUT', body: JSON.stringify({ enabled }) });
}

// --- Search (cross-type full-text, PLAN.md "Search (cross-type full-text)", milestone 25) ---

/** Full-text search across task/note/journal/project body content at once —
 * unlike `searchTasks` (tasks only, title/description/tags, no date
 * filter), matches body/description text and supports a date range. Backs
 * the Dashboard's search popup. */
export function search(params: { q: string; from?: string; to?: string; types?: SearchContentType[] }): Promise<{ results: SearchResult[] }> {
  const qs = new URLSearchParams({ q: params.q });
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.types && params.types.length > 0) qs.set('types', params.types.join(','));
  return request(`/search?${qs.toString()}`);
}

// --- Wikilinks (milestone 32, PLAN.md "Links between journals, notes and tasks") ---

/** What each `[[target]]` points at, or null for a dangling one. */
export function resolveLinks(targets: string[]): Promise<{ links: ResolvedLink[] }> {
  return request('/links/resolve', { method: 'POST', body: JSON.stringify({ targets }) });
}

/** Everything whose text links to the given journal day, note or task. */
export function getBacklinks(kind: LinkRef['kind'], id: string): Promise<{ backlinks: LinkRef[] }> {
  return request(`/links/backlinks?kind=${kind}&id=${encodeURIComponent(id)}`);
}

// --- Attachments (milestone 27, PLAN.md "File attachments") ---

export type AttachmentFolder = 'tasks' | 'journal' | 'notes' | 'projects';

export interface AttachmentInfo {
  folder: AttachmentFolder;
  filename: string;
  /** Workspace-relative path, e.g. "attachments/notes/foo.png" — what a
   * project's `profileImage` field stores directly. */
  path: string;
  /** API URL to fetch/display the file. */
  url: string;
}

/** Uploads a file into the workspace's attachments folder. Doesn't go
 * through `request()` — a multipart body must NOT carry the JSON
 * `Content-Type` header `request()` always sets; the browser needs to set
 * its own `multipart/form-data; boundary=...` instead. */
export async function uploadAttachment(folder: AttachmentFolder, file: File): Promise<{ attachment: AttachmentInfo }> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await apiFetch(`/attachments/${encodeURIComponent(folder)}`, { method: 'POST', body: formData });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(typeof body.error === 'string' ? body.error : `request failed (${res.status})`, res.status);
  }
  return res.json();
}

export { ApiError };

// --- Alerts (milestone 42, PLAN.md "Alerts") ---

export type AlertChannelName = 'telegram' | 'zalo';

export interface AlertBotStatus {
  channel: AlertChannelName | null;
  botName: string | null;
  paired: boolean;
  pairing: { code: string; expiresAt: string; link: string | null } | null;
  telegramMode: 'polling' | 'webhook';
  webhookAvailable: boolean;
  webhookUrl: string | null;
  webhookInfo: { pendingUpdates: number; lastError: string | null; lastErrorAt: string | null } | null;
  lastError: string | null;
}

export interface AlertView {
  id: string;
  seq: number;
  kind: 'journal' | 'task' | 'tasks' | 'sync-conflict' | 'test';
  title: string;
  lines: string[];
  createdAt: string;
  workspaceId: string | null;
  workspaceName: string | null;
  targetPath: string;
  inApp: boolean;
  delivery: 'bot' | 'pending' | 'in-app' | 'failed' | 'dropped';
  canSnooze: boolean;
  canDone: boolean;
  resolved: { action: 'snoozed' | 'done'; at: string; until?: string } | null;
}

export interface WorkspaceAlertSettings {
  enabled: boolean;
  isDefault: boolean;
  syncConfigured: boolean;
}

export interface TimeZoneSettings {
  timeZone: string;
  editable: boolean;
  configured: string | null;
  systemTimeZone: string;
}

export interface ReminderSettings {
  enabled: boolean;
  time: string | null;
}

export function getAlertBot(): Promise<AlertBotStatus> {
  return request('/alerts/bot');
}

export function connectAlertBot(channel: AlertChannelName, token: string): Promise<AlertBotStatus> {
  return request('/alerts/bot', { method: 'PUT', body: JSON.stringify({ channel, token }) });
}

export function disconnectAlertBot(): Promise<void> {
  return request('/alerts/bot', { method: 'DELETE' });
}

export function restartAlertPairing(): Promise<AlertBotStatus> {
  return request('/alerts/bot/pairing', { method: 'POST' });
}

export function setTelegramMode(mode: 'polling' | 'webhook'): Promise<AlertBotStatus> {
  return request('/alerts/bot/telegram-mode', { method: 'PUT', body: JSON.stringify({ mode }) });
}

export function sendTestAlert(): Promise<{ ok: true }> {
  return request('/alerts/test', { method: 'POST' });
}

export function getWorkspaceAlerts(): Promise<WorkspaceAlertSettings> {
  return request('/alerts/workspace');
}

export function setWorkspaceAlerts(enabled: boolean): Promise<WorkspaceAlertSettings> {
  return request('/alerts/workspace', { method: 'PUT', body: JSON.stringify({ enabled }) });
}

export function getAlertFeed(after: number): Promise<{ alerts: AlertView[]; latestSeq: number }> {
  return request(`/alerts/feed?after=${after}`);
}

export function getAlert(id: string): Promise<{ alert: AlertView }> {
  return request(`/alerts/${encodeURIComponent(id)}`);
}

export function snoozeAlert(id: string): Promise<{ alert: AlertView & { until: string } }> {
  return request(`/alerts/${encodeURIComponent(id)}/snooze`, { method: 'POST' });
}

export function completeAlert(id: string): Promise<{ alert: AlertView }> {
  return request(`/alerts/${encodeURIComponent(id)}/done`, { method: 'POST' });
}

export function getTimeZone(): Promise<TimeZoneSettings> {
  return request('/preferences/time-zone');
}

export function setTimeZone(timeZone: string | null): Promise<TimeZoneSettings> {
  return request('/preferences/time-zone', { method: 'PUT', body: JSON.stringify({ timeZone }) });
}

/** The daily journal reminder of the active workspace — now over REST in
 * every mode, since the server sends it (milestone 42). */
export function getReminderSettings(): Promise<ReminderSettings> {
  return request('/workspaces/active/reminder');
}

export function setReminderSettings(settings: ReminderSettings): Promise<ReminderSettings> {
  return request('/workspaces/active/reminder', { method: 'PUT', body: JSON.stringify(settings) });
}

// --- Accounts (server mode, milestone 51) ---

export interface Account {
  id: string;
  username: string;
  email: string | null;
  role: 'admin' | 'user';
  disabled: boolean;
  temporary: boolean;
  temporaryExpired: boolean;
  quotaMb: number | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuthStatus {
  mode: 'local' | 'server';
  method: 'password' | 'proxy';
  setupNeeded: boolean;
  account: Account | null;
  mustChangePassword: boolean;
}

export interface AccountWithPassword {
  account: Account;
  temporaryPassword: string | null;
}

const post = <T>(path: string, body: unknown = {}) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const getAuthStatus = () => request<AuthStatus>('/auth/status');
export const signIn = (input: { login: string; password: string }) => post<void>('/auth/login', input);
export const signOut = (everywhere: boolean) => post<void>('/auth/logout', { everywhere });
export const setUpServer = (input: { code: string; username: string; email?: string; password: string }) => post<void>('/auth/setup', input);
export const changePassword = (input: { currentPassword: string; newPassword: string }) => post<void>('/auth/password', input);

// --- Assistants connecting from outside (server mode, milestones 52-53) ---

export type AgentScope = 'read' | 'propose' | 'write';
export interface AgentAccess {
  scope: AgentScope;
  workspaceId: string;
  allWorkspaces: boolean;
}
export interface Agent {
  id: string;
  kind: 'token' | 'oauth';
  name: string;
  scope: AgentScope;
  workspace: string | null;
  allWorkspaces: boolean;
  redirectHost: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}
/** An assistant asking to sign in. */
export interface AgentRequest {
  name: string;
  verifiedHost: string | null;
  redirectHost: string;
  local: boolean;
  maxScope: AgentScope;
  problem: string | null;
  cancelUrl: string;
}

export const listAgents = () => request<{ url: string; agents: Agent[] }>('/agents');
export const createAgentToken = (input: { name: string } & AgentAccess) => post<{ agent: Agent; token: string }>('/agents/tokens', input);
export const revokeAgent = (id: string) => request<void>(`/agents/${id}`, { method: 'DELETE' });
export const checkAgentRequest = (params: Record<string, string>) => post<AgentRequest>('/agents/authorize/check', { params });
export const approveAgentRequest = (params: Record<string, string>, choice: AgentAccess) => post<{ redirectTo: string }>('/agents/authorize/approve', { params, choice });

export const listAccounts = () => request<{ accounts: (Account & { usedBytes: number })[] }>('/users');
export const createAccount = (input: { username?: string; email?: string; role: Account['role']; useExistingFolder: boolean }) => post<AccountWithPassword>('/users', input);
export const updateAccount = (id: string, patch: Partial<Pick<Account, 'email' | 'role' | 'disabled' | 'quotaMb'>>) => request<{ account: Account }>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) });
export const resetAccountPassword = (id: string) => post<AccountWithPassword>(`/users/${id}/password`);
export const deleteAccount = (id: string, deleteFiles: boolean) => request<void>(`/users/${id}?deleteFiles=${deleteFiles}`, { method: 'DELETE' });

export interface ServerSettings {
  allowedPrivateHosts: string[];
}
export const getServerSettings = () => request<ServerSettings>('/users/settings');
export const setServerSettings = (settings: ServerSettings) => request<ServerSettings>('/users/settings', { method: 'PUT', body: JSON.stringify(settings) });

/** The SSH key this account's git sync uses. */
export const getGitKey = () => request<{ publicKey: string }>('/vault/git/key');
