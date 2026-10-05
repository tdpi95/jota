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
