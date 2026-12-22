# Milestone 50 — User context

Phase 6.1 of the [self-hosting proposal](../proposals/self-hosted.md): the groundwork for several accounts on one server. Design: PLAN.md "User context — milestone 50".

## What was built

- **`lib/context.ts`** (the context), **`lib/users.ts`** (`listActiveUserIds`, `forEachUser`), **`lib/requestContext.ts`** (mounted once on `/api`).
- **`getServerHome()`** split from `getJotaHome()`; the launcher and login service use the former.
- **Workspace per window**: `X-Jota-Workspace`, `?workspace=` for images and links, `client/src/lib/workspaceScope.ts`.
- **Per user**: the alert queue and tick, the bot's receive state, auto sync, calendar refresh, startup indexing. `setCommitClient` became `runWithCommitClient`.

## Small design calls made while building

- **Server mode answers 401 to everything** until milestone 51. Before, `JOTA_MODE=server` served the API with no login.
- **`users.json` is only read here**, for the background jobs; milestone 51 writes it. An account whose `disabled` is anything but absent or `false` counts as off.
- **Auto sync covers workspaces in use**, not only the last opened, or a second window's workspace would silently stop syncing. "In use" is a request in the past 10 minutes (windows poll every few seconds).
- **A workspace's first request since the server started also indexes it**, since a window may be on one that wasn't opened last.
- **The bot's receive loop starts from a clean context.** It's often started by a request and outlives it, and would otherwise stay on that window's workspace.

## Found along the way

- **An autosave could land in the wrong workspace.** Switching within the autosave delay sent the pending journal text to the new workspace, over that day's entry. This predates the milestone. Switching now saves first.
- **`alerts.test.ts` read the developer's real `~/.jota`** in a few calls that take no `homeDir`. The fail-closed check exposed it; those tests now run as an account in a scratch folder.
- **multer 2.4 keeps the async context itself**, so uploads need no special handling. A test guards it.

## Verified

- `npm test -w server`, including `lib/context.test.ts`.
- Live (scratch workspaces, two windows, 2026-12-22): each stayed on its own workspace while the other switched, and after a reload; the same image path showed each workspace's own picture; a line typed just before switching was saved in the workspace it was typed in; removing a workspace in one window moved the other to the last opened.
- **Not covered**: real accounts over a browser (milestone 51). The account tests use a stand-in for the login check.
