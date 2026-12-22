# Milestone 22 — Concurrent-write safety

Phase 7 of the [self-hosting proposal](../proposals/self-hosted.md), first raised and deferred long before it. Design: PLAN.md "Concurrent writes — milestone 22".

## Small design calls made while building

- **Both candidate fixes were needed**: the lock for two processes, the check for old forms.
- **Field by field in the app**, not one version per item as proposed. An assistant setting a due date while a title is being edited isn't worth a question.
- **A SQLite transaction as the lock**, not a lock file, which needs guesswork about whether its owner is still alive.
- **No lock without `.jota/`**: creating it in a folder jota never opened put a cache file into that folder's git history (two existing tests caught this).
- **Whitespace at the ends doesn't count as a change**: files end in a line break the editor's text doesn't have.
- **The two editors' autosave code became one hook.** Saves run one after another; otherwise the second would clash with the first.
- **Renaming a note saves pending text first**, then renames.

## Found along the way

- **A WebDAV pull could overwrite an edit saved during its download.** It decided what to replace before waiting on the network. Fixed, also when resolving a conflict.
- **Text whose last save failed was lost on leaving the page.** It's now kept and offered again.

## Verified (2026-12-22)

- `npm test -w server`. The process test fails when the lock is switched off.
- Live, on a scratch workspace, with changes made through the API while editing: note (a tag merged silently, a body clash, leaving, reloading, "Keep mine"), journal (a link change merged, "Use the other version"), task form (only the title asked about; due date and description kept), rename with unsaved text, delete.
- **Not covered**: two real devices, a real assistant using `expectedVersion`, project and memory forms and the Vietnamese texts on screen.
