# Milestone 33 notes (Task priority)

[← back to PROGRESS.md](../../PROGRESS.md)

Requested by the user (2026-10-05) right after the Dashboard All/Doing/Todo status switch (see PLAN.md's Dashboard bullet). Three forks were confirmed with `AskUserQuestion` before building:

- **Storage**: a new `@priority(...)` token, not the `#high` tag convention PLAN.md used to suggest. It keeps priority separate from tags, so it is sortable and a typo can't silently become a tag.
- **Levels**: high / medium / low. No priority is `null`, not a fourth level.
- **UI scope**: badge, form field and sorting. A Dashboard priority filter was deliberately left out.

## What changed

- `types.ts`: `TASK_PRIORITIES` / `TaskPriority`, `Task.priority`.
- `lib/markdown/taskLine.ts`: token is emitted right after `@due`. Read is lenient (case-insensitive, any position). An unknown value reads as `null` instead of failing the whole project file, which matches the rest of the grammar's tolerance for hand edits.
- `services/tasks.ts`: `normalizePriority` validates REST/MCP input. `null` or `''` clears, `undefined` leaves the field untouched, anything else invalid throws a 400.
- Index: `tasks.priority TEXT`, added by the same try/catch `ALTER TABLE` pattern as `checklist`, plus a `source_mtime = 0` reset so files that already carry the token are backfilled on the next reconcile.
- REST routes and MCP `create_task` / `update_task` accept `priority`.
- Client: `PriorityBadge`, a select in `TaskForm` (reuses `.quick-add-select`), badge in `TaskRow` and `TaskDetailView`, `byPriority` in `lib/tasks.ts`, i18n in en + vi.

## Decisions and gotchas

- The Dashboard sorts each bucket by priority *before* the `BUCKET_LIMIT` slice, otherwise a high-priority task could sit behind "+N more". `Array.prototype.sort` is stable, so equal priorities keep the server's due-date order.
- The Kanban board is not priority-sorted: its order is the user's own drag order, stored as file position.
- An existing `#high` tag is not migrated to a priority. It stays a plain tag.
- The `low` badge uses the green tokens: in the default accent palette an accent-colored `low` looked too close to `high`.

## Verified live

An isolated scratch server and a throwaway Vite config on spare ports. The user's own `npm run dev` session was running on 5173/4174 against their real vault and was not touched. Created tasks at each level via the API and confirmed `@priority(...)` in the file, the 400 on a bad value, the Dashboard ordering (high → medium → low → none), and an edit-form change High → Low landing in the file.

## Follow-up: Kanban "Sort by priority" toggle

Requested right after the milestone. A `ProjectDetailPage` toolbar toggle (`aria-pressed`, `.ws-row-btn`) sorts the Todo and Doing columns with the shared `byPriority`. It is view-only. It started out ephemeral, like the Dashboard status switch, and was then persisted at the user's request (see below). Done stays newest-first.

While it is on, within-column reordering is disabled: the drop indicators are hidden and a same-column drop is ignored, because `afterTaskId` is a position in the file and the visible order no longer matches it. A cross-column drop sends only `status`, with no `afterTaskId`, so the task keeps its file position. Verified live on a scratch server: with the toggle on, Todo ordered Medium, Low, Low, then unprioritized, with ties in file order, and the column returned to file order with it off. The drag-and-drop path itself was not exercised in the browser.

### Persisting the toggle

Requested next: remember the toggle. It follows the existing app-wide preference pattern (`~/.jota/config.json`, not per-workspace and not vault content). `projectSortByPriority?: boolean` is added to `WorkspaceRegistry`, with `get/setProjectSortByPriorityPreference` in `services/workspaces.ts` (default `false`) and `GET/PUT /api/preferences/project-sort-by-priority` (`{ enabled }`, 400 on a non-boolean). `ProjectDetailPage` fetches it once and applies it over the default, and writes it on each toggle.

It is one setting shared by every project, not per project. Verified live on a scratch server: toggle on, full reload, still on and still sorted, and `config.json` had the key. The invalid-body 400 was confirmed with curl. `npm test -w server` is at 237 with the new default/persist test.
