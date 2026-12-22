// Client-side mirrors of server/src/types.ts + the service-layer response
// shapes the REST API actually returns. Duplicated rather than imported
// (client/server are separate npm workspaces/tsconfigs, per the project
// scaffold) — keep these in sync with server/src/types.ts and
// server/src/lib/index/queries.ts's `IndexedTask` by hand if either changes.

export type TaskStatus = 'todo' | 'doing' | 'done';

/** Sub-task checklist entry — plain text + done state, no due/tags/time
 * tracking of its own (server/src/types.ts's `ChecklistItem`). */
export interface ChecklistItem {
  text: string;
  done: boolean;
}

/** Highest first; a task with no priority has `null`, not a fourth level. */
export const TASK_PRIORITIES = ['high', 'medium', 'low'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface Task {
  id: string;
  status: TaskStatus;
  text: string;
  /** YYYY-MM-DD, or null if no due date. */
  due: string | null;
  priority: TaskPriority | null;
  /** One-shot reminder, `YYYY-MM-DDTHH:MM` local time (the format a
   * `datetime-local` input uses); removed from the file once it fires. */
  remind: string | null;
  /** Recurrence rule (lib/every.ts), or null. */
  every: string | null;
  /** Links a habit's occurrences for its streak. */
  series: string | null;
  /** ISO8601 UTC, set once at creation and never rewritten. */
  created: string;
  /** ISO8601 UTC, present only while status === 'doing'. */
  doingSince: string | null;
  /** Cumulative minutes spent in 'doing', across all past doing-periods. */
  spentMinutes: number;
  /** YYYY-MM-DD, present only while status === 'done'. */
  doneAt: string | null;
  tags: string[];
  description: string | null;
  checklist: ChecklistItem[];
}

export interface ProjectFrontmatter {
  name: string;
  /** YYYY-MM-DD */
  created: string;
  archived: boolean;
  description: string;
  /** Every project belongs to exactly one group; falls back to "Default"
   * when not set. Tasks have no group of their own — they inherit this
   * from their project. */
  group: string;
  /** Hex color, e.g. "#4f86f7" — server-assigned, always present. */
  color: string;
  /** Workspace-relative path to an uploaded profile image (milestone 27,
   * PLAN.md "File attachments"), e.g. "attachments/projects/foo.png".
   * Optional — most projects have none, falling back to the color swatch. */
  profileImage?: string;
}

export interface ProjectSummary {
  slug: string;
  frontmatter: ProjectFrontmatter;
  tasks: Task[];
}

export interface JournalFrontmatter {
  /** YYYY-MM-DD */
  date: string;
  tags: string[];
  /** Task ids, insertion-ordered, deduped. */
  linkedTasks: string[];
}

export interface JournalEntry {
  date: string;
  frontmatter: JournalFrontmatter;
  body: string;
}

export interface JournalEntrySummary {
  date: string;
  hasBody: boolean;
  tags: string[];
}

/** `GET /api/journal/:year/full` — same as `JournalEntrySummary` plus the
 * actual body text, for views (CalendarPage's "show all journal entries"
 * list) that need to preview/expand content rather than just a has-entry
 * dot. */
export interface JournalEntryFull extends JournalEntrySummary {
  body: string;
  linkedTasks: string[];
}

/** `lib/index/queries.ts`'s `IndexedTask` — the shape aggregate endpoints
 * (`/api/tasks/open`, `/api/tasks/search`) return: a `Task` with the owning
 * project's slug/name/color joined in, so list views don't need a second
 * request per task for badges. */
export interface IndexedTask {
  id: string;
  projectSlug: string;
  projectName: string;
  projectColor: string;
  /** The owning project's group — inherited, not stored on the task. */
  projectGroup: string;
  text: string;
  status: TaskStatus;
  due: string | null;
  priority: TaskPriority | null;
  remind: string | null;
  /** Recurrence rule (lib/every.ts), or null. */
  every: string | null;
  /** Links a habit's occurrences for its streak. */
  series: string | null;
  createdAt: string;
  doingSince: string | null;
  spentMinutes: number;
  doneAt: string | null;
  tags: string[];
  description: string | null;
  checklist: ChecklistItem[];
}

/** `lib/workspaces.ts`'s `WorkspaceSyncConfig` — absent/undefined on a
 * `Workspace` means the same thing as `{provider: 'none'}` (an entry written
 * before remote sync existed never gains the field until a remote is set).
 * Exactly one provider is active at a time (PLAN.md milestone 29's "one
 * provider active per workspace" model) — the Settings page's provider
 * selector switches which one this is by writing to that provider's own
 * config endpoint, or clears it back to `'none'` via `DELETE /api/vault/sync`. */
export type WorkspaceSyncConfig =
  | { provider: 'none' }
  | { provider: 'git-remote'; remoteUrl: string; lastSyncedAt: string | null }
  | { provider: 'webdav'; url: string; username: string; password: string; lastSyncedAt: string | null };

export interface Workspace {
  id: string;
  path: string;
  name: string;
  lastOpenedAt: string;
  sync?: WorkspaceSyncConfig;
}

/** `services/autoSync.ts`'s `AutoSyncRun`/`AutoSyncStatus` (PLAN.md "Auto
 * sync") — a scheduled pull-then-push for whichever provider is active. */
export interface AutoSyncRun {
  at: string;
  ok: boolean;
  error: string | null;
  conflicts: string[];
  newConflicts: string[];
  changedLocal: boolean;
}

export interface AutoSyncStatus {
  intervalMinutes: number | null;
  running: boolean;
  lastRun: AutoSyncRun | null;
}

export const AUTO_SYNC_INTERVALS = [5, 15, 30, 60] as const;

/** `lib/sync/types.ts`'s `SyncStatus`/`PullResult` — back the Settings page's
 * Sync panel (milestone 16, git-remote provider only). */
export interface SyncStatus {
  remoteUrl: string | null;
  ahead: number | null;
  behind: number | null;
  dirty: boolean;
  lastSyncedAt: string | null;
}

export type PullResult = { conflict: false } | { conflict: true; files: string[] };

/** `lib/sync/webdav.ts`'s `WebDavStatus`/`WebDavSyncResult` — back the
 * Settings page's Sync panel when the WebDAV provider is active (milestone 29). */
export interface WebDavPendingChange {
  path: string;
  change: 'added' | 'modified' | 'deleted';
}

export interface WebDavStatus {
  toPush: number;
  toPull: number;
  pushFiles: WebDavPendingChange[];
  pullFiles: WebDavPendingChange[];
  conflicts: string[];
  lastSyncedAt: string | null;
}

export interface WebDavSyncResult {
  synced: string[];
  conflicts: string[];
}

/** `lib/sync/webdav.ts`'s conflict-detail shapes — back the WebDAV conflict
 * resolver (`WebdavConflictModal`). */
export type WebDavFileState = 'created' | 'modified' | 'deleted' | 'same';

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: { type: ' ' | '+' | '-'; text: string }[];
}

export type MergeChunk = { kind: 'ok'; lines: string[] } | { kind: 'conflict'; local: string[]; remote: string[]; base: string[] | null };

export interface WebDavFileVersion {
  localMtimeMs: number | null;
  remoteEtag: string | null;
}

export interface WebDavConflictDetail {
  path: string;
  local: WebDavFileState;
  remote: WebDavFileState;
  isText: boolean;
  hasBase: boolean;
  localSize: number | null;
  remoteSize: number | null;
  localChanges: DiffHunk[] | null;
  remoteChanges: DiffHunk[] | null;
  differences: DiffHunk[] | null;
  merge: MergeChunk[] | null;
  version: WebDavFileVersion;
}

export type WebDavResolution = { choice: 'local' } | { choice: 'remote' } | { choice: 'merged'; content: string };

/** `lib/sync/webdav.ts`'s `WebDavTestResult` — backs the Settings page's
 * "Test connection" button. */
export type WebDavTestResult = { ok: true } | { ok: false; reason: 'auth' | 'not-found' | 'other'; message: string };

/** `lib/vaultGit.ts`'s `CommitInfo` — backs `HistoryPanel` (milestone 15). */
export interface HistoryCommit {
  hash: string;
  /** ISO8601, commit date. */
  date: string;
  message: string;
}

/** `lib/index/queries.ts`'s `CalendarTaskMark`/`CalendarDay` — the sparse
 * per-day marks `GET /api/calendar/:year/:month` returns, backing
 * `CalendarSidebar`'s dots. */
export interface CalendarTaskMark {
  taskId: string;
  projectSlug: string;
  projectColor: string;
  text: string;
  status: TaskStatus;
  reason: 'due' | 'linked';
}

export interface CalendarDay {
  date: string;
  hasJournalEntry: boolean;
  tasks: CalendarTaskMark[];
}

export interface NoteFrontmatter {
  title: string;
  /** ISO8601 UTC, set once at creation and never rewritten. */
  created: string;
  /** ISO8601 UTC, rewritten on every write. */
  updated: string;
  tags: string[];
}

export interface Note {
  slug: string;
  frontmatter: NoteFrontmatter;
  body: string;
}

/** `lib/index/queries.ts`'s `IndexedNote` — metadata only, no body (the
 * index never caches note body text) — backs the notes list page. */
export interface IndexedNote {
  slug: string;
  title: string;
  created: string;
  updated: string;
  tags: string[];
}

/** `lib/index/queries.ts`'s `IndexedProject` — the cross-type search
 * result's project shape (milestone 25 follow-up). */
export interface IndexedProject {
  slug: string;
  name: string;
  description: string;
  group: string;
  color: string;
  archived: boolean;
  created: string;
}

/** `lib/index/queries.ts`'s `SearchContentType`/`SearchResult` — backs
 * `GET /api/search` (milestone 25 "Search (cross-type full-text)"). Each
 * result carries a `date` (the type's own natural date field — see
 * PLAN.md) and a `snippet` excerpt with the match marked in `**bold**`. */
export type SearchContentType = 'task' | 'note' | 'journal' | 'project' | 'memory';

/** One body line a search hit — `line` is 1-based within the body, `text` an
 * excerpt of it, `ranges` the `[start, end)` offsets in `text` to highlight.
 * Absent on a result that only matched a title/tag. */
export interface SearchLineMatch {
  line: number;
  text: string;
  ranges: [number, number][];
}

export interface TaskSearchResult {
  type: 'task';
  date: string;
  snippet: string;
  task: IndexedTask;
}

export interface NoteSearchResult {
  type: 'note';
  date: string;
  snippet: string;
  note: IndexedNote;
  matches?: SearchLineMatch[];
  totalMatches?: number;
}

export interface JournalSearchResult {
  type: 'journal';
  date: string;
  snippet: string;
  tags: string[];
  matches?: SearchLineMatch[];
  totalMatches?: number;
}

export interface ProjectSearchResult {
  type: 'project';
  date: string;
  snippet: string;
  project: IndexedProject;
  matches?: SearchLineMatch[];
  totalMatches?: number;
}

export interface MemorySearchResult {
  type: 'memory';
  date: string;
  snippet: string;
  memory: IndexedMemory;
  matches?: SearchLineMatch[];
  totalMatches?: number;
}

export type SearchResult = TaskSearchResult | NoteSearchResult | JournalSearchResult | ProjectSearchResult | MemorySearchResult;

// --- Memory (milestone 44) — server/src/types.ts + lib/index/queries.ts ---

export const MEMORY_TYPES = ['profile', 'preference', 'decision', 'fact', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

export interface MemoryFrontmatter {
  type: MemoryType;
  description: string;
  created: string;
  updated: string;
  /** `user` (written in the app) or the MCP client's name. */
  source: string;
  tags: string[];
  supersedes: string | null;
  validUntil: string | null;
  status: 'active' | 'pending';
  proposal?: 'forget';
}

export interface Memory {
  slug: string;
  frontmatter: MemoryFrontmatter;
  body: string;
}

export interface IndexedMemory {
  slug: string;
  type: MemoryType;
  description: string;
  created: string;
  updated: string;
  source: string;
  tags: string[];
  supersedes: string | null;
  validUntil: string | null;
  status: 'active' | 'pending';
  proposal: 'forget' | null;
  body: string;
}

/** `GET /api/memory` row: the index entry plus what recall does with it. */
export interface MemoryListItem extends IndexedMemory {
  supersededBy: string | null;
  expired: boolean;
  recallable: boolean;
}

/** A 1-based line + column — a tab's remembered cursor (milestone 38). Not a
 * raw offset, so it still lands somewhere sensible after the file changed. */
export interface EditorPosition {
  line: number;
  col: number;
}

/** A note/journal tab's editor view as it was left (mirrors the server's
 * `TabEditorState`). `scrollTop` is the CodeMirror scroller's own; the page's
 * scroll lives on the tab. */
export interface TabEditorState {
  mode: 'edit' | 'preview';
  anchor: EditorPosition;
  head: EditorPosition;
  scrollTop: number;
  focused: boolean;
}

/** One open tab (milestone 38): a client route plus what's needed to put the
 * view back as it was left. */
export interface Tab {
  id: string;
  /** Pathname + search, e.g. `/notes/reading-list`. */
  path: string;
  scrollY: number;
  editor?: TabEditorState;
}

export interface TabsState {
  tabs: Tab[];
  activeId: string;
}

/** `GET /api/today` (milestone 45): the day briefing behind the Dashboard's
 * plan card, the same data the MCP `get_today` tool returns. */
export interface TodayTask {
  id: string;
  projectSlug: string;
  projectName: string;
  text: string;
  status: TaskStatus;
  due: string | null;
  priority: TaskPriority | null;
  every: string | null;
}

/** A calendar event (milestone 49). Times are local, `YYYY-MM-DDTHH:MM`; an
 * all-day event has days, `end` being its last. */
export interface ScheduleEvent {
  calendar: string;
  title: string;
  location: string | null;
  allDay: boolean;
  start: string;
  end: string;
}

export interface Schedule {
  from: string;
  to: string;
  timeZone: string;
  events: ScheduleEvent[];
  total: number;
  calendars: { name: string; fetchedAt: string | null; error: string | null }[];
}

export interface CalendarFeed {
  id: string;
  name: string;
  host: string;
  fetchedAt: string | null;
  error: string | null;
}

export interface Today {
  date: string;
  plan: { markdown: string; tasks: TodayTask[]; missing: string[] } | null;
  tasks: { overdue: TodayTask[]; dueToday: TodayTask[]; doing: TodayTask[] };
  counts: { overdue: number; dueToday: number; doing: number; open: number; inbox: number };
  events: ScheduleEvent[];
  previousDay: { date: string; firstLines: string[]; plan: string | null } | null;
}

/** `GET /api/habits` (milestone 48): a recurring `#habit` task. */
export interface Habit {
  taskId: string;
  projectSlug: string;
  projectName: string;
  text: string;
  every: string;
  due: string | null;
  state: 'due' | 'done' | 'upcoming';
  streak: number;
  recent: { date: string; state: 'done' | 'missed' | 'pending' }[];
}

/** `GET /api/inbox` (milestone 47): captures waiting to be sorted — open
 * tasks of the reserved `inbox` project. */
export const INBOX_SLUG = 'inbox';

export interface Inbox {
  slug: typeof INBOX_SLUG;
  name: string;
  exists: boolean;
  tasks: Task[];
  count: number;
}

/** `GET /api/vault/activity` (milestone 46): the git log as a feed. */
export type ActivityActor = 'you' | 'assistant' | 'jota' | 'sync';

export interface ActivityItem {
  commit: string;
  time: string;
  actor: ActivityActor;
  origin: string;
  client: string | null;
  tool: string | null;
  action: string;
  summary: string;
  target: { kind: 'task' | 'project' | 'note' | 'journal' | 'memory' | 'attachment'; id: string; projectSlug?: string } | null;
  files: string[];
  reverts: string | null;
  undoneBy: string | null;
}

export interface ActivityResult {
  available: boolean;
  items: ActivityItem[];
  counts: { you: number; jota: number; sync: number; assistants: { client: string | null; count: number }[] };
  pendingMemories: number;
}
