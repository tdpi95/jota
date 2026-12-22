# jota

A personal, local-first daily-tasks + journal app backed entirely by plain markdown files: tasks grouped by project, journal/daily notes bucketed by year. Node/Express + TypeScript backend, Vite/React + TypeScript frontend. **The server is the app**: in local mode (the default) the `jota` launcher runs it on the user's own machine as a login service and opens it in a Chromium `--app` window or an installed PWA; the same server can also be self-hosted (`JOTA_MODE=server`, see [docs/proposals/self-hosted.md](docs/proposals/self-hosted.md)). There is no Electron any more (retired in milestone 43) — don't bring it back. No hosted backend. No accounts in local mode; server mode has several, each with private workspaces (milestone 51), so run per-person work inside the user context (`lib/context.ts`, milestone 50) and key in-memory state by user or workspace.

**Before doing anything else in this project, read [PLAN.md](PLAN.md) (the full design) and [PROGRESS.md](PROGRESS.md) (what's actually built vs. not).** PROGRESS.md itself is just the milestone checklist + a "Key decisions log" — each milestone's detailed build notes (design rationale, gotchas, "Verified live" narratives) live one-per-milestone under [docs/progress-notes/](docs/progress-notes/), linked from PROGRESS.md's checklist; open a specific note file only when picking that milestone back up or checking why a past decision was made, rather than reading them all up front. Do not re-derive or re-litigate decisions already made there — treat them as settled unless the user says otherwise. If a change touches the design, update PLAN.md itself (it's the living doc, not a snapshot); update PROGRESS.md's checklist whenever a milestone starts or a Verify step actually passes, and append that milestone's detail to its own file under `docs/progress-notes/` (a new file for a new milestone).

## What this is, in short

- **Storage**: everything lives in a "workspace" — any folder on disk the user points the app at (Obsidian's model). Markdown files under it are the *only* source of truth; a `node:sqlite` index at `<workspace>/.jota/cache/index.sqlite3` is a derived, always-rebuildable cache — code must never require the index to interpret vault content correctly.
- **Task files**: one per project at `<workspace>/projects/<slug>.md`. Tasks are GFM checkboxes with a custom inline-token grammar (`@due(...)`, `@created(...)`, `@doingSince(...)`, `@spent(...)`, `@every(...)`, `@series(...)`, `#tag`, `<!-- id:t_xxxxxxxx -->`) plus an indented free-text description block. See PLAN.md's "Storage format" section for the exact grammar — don't improvise a variant.
- **Journal files**: one per day at `<workspace>/journal/<YYYY>/<YYYY-MM-DD>.md`, frontmatter + freeform body, with a `linkedTasks` array referencing task ids.
- **Memory files** (milestone 44): one durable fact per file at `<workspace>/memory/<slug>.md` (type, one-line description, source, supersedes, validUntil, status), what AI assistants read through the MCP `recall` tool and write with `remember`. `#private` items and excluded projects are hidden from MCP only; `JOTA_MCP_SCOPE` (read/propose/write) sets what an MCP config may do, and `propose` writes wait in the Memory page's inbox.
- **Time tracking** is automatic and tied to status: moving a task to "doing" starts an implicit timer, moving it away folds elapsed time into a cumulative `@spent` total. There is no separate start/stop control — don't add one.
- **Agent access is via MCP**, not a custom chat feature — a local stdio MCP server (`server/src/mcp/`) exposes full read+write tools over the same service layer the REST API uses, targeting an explicit workspace via `JOTA_WORKSPACE`.
- **Every workspace is its own git repo**, auto-committed on every write, tagged by origin (`[api]` vs `[mcp:<tool>]`) — this is the undo mechanism for unwanted agent edits, independent of the REST API's SQLite index.
- **Business logic lives in `server/src/services/*.ts`**, not in Express route handlers — both the REST routes and the MCP tools must call these same functions. Don't duplicate logic between the two front doors.
- **Everything goes over HTTP**: the client only talks to `/api/...`. What a browser can't do itself goes through local-mode-only server routes (`services/localDesktop.ts`: folder browser, open in the OS, Run at login), which 404 in server mode.
- **Alerts** (daily journal reminder, task reminders, sync conflicts) are scheduled by the server (`server/src/services/alerts.ts`, milestone 42) and sent to a Telegram or Zalo bot, with an open jota window (browser notifications) as the fallback. The server decides local time: the OS zone in local mode, a `timeZone` preference in server mode.

## Architecture map

See PLAN.md for full detail; quick pointers:
- `server/src/lib/markdown/taskLine.ts` — the task-line grammar parser/serializer. Everything else depends on this being exactly right; changes here need the round-trip test re-run.
- `server/src/lib/workspaces.ts` — workspace registry (`~/.jota/config.json`), open/switch/remove.
- `server/src/lib/index/{db,reindex}.ts` — `node:sqlite` schema + reconciliation (stat-diff, not blind full reparse).
- `server/src/lib/vaultGit.ts` — git init/commit/revert/remote wrapper.
- `server/src/services/*.ts` — the one implementation of business logic, called by both `routes/` and `mcp/`.
- `server/src/mcp/` — the MCP server (separate process, stdio transport); `services/{memory,recall,privacy}.ts` hold its memory, briefing and privacy rules (milestone 44).
- `client/src/` — Vite/React/TanStack Query/React Router frontend.
- `server/src/cli/jota.ts` — the `jota` launcher (open/serve/stop/status/install/mcp); `lib/loginService.ts` the login service; `scripts/build-local-dist.mjs` the portable download (`npm run package`).
- `server/src/services/alerts.ts` + `alertBot.ts` — the alert scheduler and the Telegram/Zalo bot connection (milestone 42).
- `server/src/services/today.ts` + `lib/markdown/planSection.ts` — the day briefing (`get_today`) and the journal's `## Plan` section (milestone 45); `services/activity.ts` — the activity feed parsed from the git log (milestone 46); `services/inbox.ts` + `moveTask` in `services/tasks.ts` — the reserved `inbox` project and sorting it (milestone 47); `lib/every.ts` + `services/habits.ts` — recurring tasks and habit streaks (milestone 48); `lib/ics.ts` + `services/schedule.ts` — read-only calendar feeds (milestone 49).
- `server/src/lib/{context,requestContext,users}.ts` — whose work this is and which workspace it's about, for every request and background job; `client/src/lib/workspaceScope.ts` the window's side (milestone 50).
- `server/src/services/{accounts,auth}.ts`, `lib/{serverRequestGuard,sessions,password}.ts` — accounts and login in server mode; `lib/{vaultPaths,gitEnv,netGuard}.ts` — what keeps accounts apart: use `markdownFile` for a path from a request, `gitEnv()` for every git call and the guarded agents for every link a user types. `lib/isolation.test.ts` checks every route (milestone 51). `lib/accountLog.ts` records account events (never secrets); `lib/appHeaders.ts` is the pages' content security policy: a new outside address called from the browser goes there.
- `server/src/lib/{vaultLock,editGuard}.ts` — one writer at a time per workspace, and refusing edits based on old content; `client/src/lib/{useAutosave,conflicts}.ts` the app's side (milestone 22). Wrap a new service function that writes in `locked(...)`.
- `server/src/routes/remoteMcp.ts` + `services/agents.ts` + `lib/agentGrants.ts` — assistants connecting to a self-hosted jota: `/mcp`, access tokens and the OAuth sign-in (milestones 52–53). A new MCP tool needs one of the hints (`READS`, `ADDS`, `CHANGES`, `DELETES`) in `mcp/tools.ts`.
- `design/` — the UI prototype canvas (source `.dc.html` files + a live editable link); see `design/README.md` before touching it.

## Working conventions for this project

- Don't add a feature or convention not already in PLAN.md without checking with the user first — several designs here (task grammar, sync model, workspace model) were arrived at after explicitly ruling out alternatives; re-introducing one of those alternatives without being asked is a regression, not an improvement.
- Markdown files must stay hand-editable and portable outside the app — never make a feature depend on the SQLite index, on `.jota/`, or on the app having ever run, to be meaningful.
- Any change to the on-disk grammar (task line tokens, frontmatter shape) needs the parser *and* serializer updated together, and the round-trip test re-verified.
- When adding a route or MCP tool, put the actual logic in a service function, not inline in the handler.
- Run the Verify step listed for a milestone in PLAN.md before checking it off in PROGRESS.md — "code written" and "milestone done" aren't the same thing here.

## Commands

```bash
npm run dev     # server (tsx watch, port JOTA_PORT or 4174) + Vite on 5173; set JOTA_PORT (and JOTA_HOME) if an installed jota holds 4174
npm test        # server unit tests (node's built-in test runner via tsx)
npm run package # the portable local-mode download, into release/local/
```
