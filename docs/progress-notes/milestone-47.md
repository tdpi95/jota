# Milestone 47 — Inbox

Phase 5.3 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "start next phase". Design: PLAN.md "Inbox — milestone 47".

## Decisions taken with the user (2026-12-19)

- **Where inbox items live**: a reserved project, `projects/inbox.md` (the proposal's recommendation), not an `#inbox` tag on tasks in other projects.
- **Telegram capture**: yes. A message to the paired alert bot becomes an inbox task. Zalo stays alerts-only until Phase 6 gives it a webhook.
- **Scope of this session**: 5.3 only. 5.4 (recurring tasks, the `@every(...)` token) and 5.5 wait for their own milestones.

## What was built

- **`services/projects.ts`**: `INBOX_SLUG`/`INBOX_NAME`, `loadProjectFileForWrite` (the inbox is created by the first write into it), `getProject('inbox')` reading as an empty project before then, and `saveProjectFiles` (several project files in one commit; `saveProjectFile` now calls it).
- **`services/tasks.ts`**: `createTask` writes through `loadProjectFileForWrite`; new `moveTask`.
- **`services/inbox.ts`**: `getInbox`, `captureToTask` (message → task line + description), `captureToInbox`.
- **Routes**: `GET /api/inbox` (`routes/inbox.ts`), `POST /api/projects/:slug/tasks/:taskId/move`.
- **MCP** (`mcp/tools.ts`): `move_task` (write scope; privacy on both sides), `create_task`'s description mentions `inbox`, and three sentences in `MCP_INSTRUCTIONS` on capturing and sorting. `get_today` gained `counts.inbox`.
- **Telegram** (`services/alertBot.ts` `captureMessage`, `lib/alerts/bots.ts` `downloadTelegramFile`, `lib/alerts/strings.ts` en/vi replies): only the paired chat; commands ignored; photos and files saved with `saveAttachment` and embedded with the same markdown the app's attachment button writes. The pairing confirmation now says messages go to the Inbox.
- **Client**: `components/InboxCard.tsx` on the Dashboard; the quick-add (`QuickAddTaskModal.tsx`) lists Inbox first and defaults to it; `api.getInbox` / `api.moveTask`; `Inbox` type and `INBOX_SLUG`; en/vi `inbox.*` strings and a "Moved task" activity label; CSS.
- **Docs**: an "Inbox" README bullet and tool count 30 → 31, a "Sort the inbox" routine in `docs/assistant-routines.md`.

## Small design calls made while building

- **The inbox is created by what goes into it**, in the same commit, rather than by a separate "create project" commit; reading it before then returns an empty project, so an assistant's `get_project('inbox')` and the card never see a 404. An existing project with the slug `inbox` simply is the inbox.
- **`move_task`'s commit message** is `move_task <id> <from>→<to> (<to>)`: the trailing `(<to>)` makes the activity feed link to the task where it is now, and the `from→to` part shows as the row's detail.
- **Captures go to the workspace the app has open.** The bot is one per install and alerts already cover every workspace, but a capture needs one target, and the open workspace is the one you'd look at.
- **Commit origin `telegram`** for bot captures: it's you writing, so the activity feed counts it under "You" without a new actor.
- **Quick-add default**: Inbox replaces "the most recently active project" (that order is kept for the rest of the list). Picking a project is still one change of the select.
- Moving an item that isn't a task into a note or memory takes two commits (create, then `delete_task`), not the proposal's one; the activity feed shows both and either can be undone.
- **Not built**: a separate mobile capture screen (the bot is the phone capture for now; Phase 9's PWA share target is the planned one) and email-in.

## Verified

- `npm test`: 352 pass, 0 fail, twice (4 in `services/inbox.test.ts`, 2 in `mcp/inbox.test.ts`, 2 new in `services/alerts.test.ts` with `getFile` and file downloads added to its fake bot API; `tools.test.ts`'s tool list and `today.test.ts`'s counts updated). One run had `lib/sync/webdav.test.ts`'s "a resolution is refused…" fail once; it passes alone with and without these changes and in the next two full runs, so it's a timing flake under load, unrelated.
- `tsc --noEmit` clean for server and client; `npm run build -w client` clean.
- **Live** (scratch `JOTA_HOME`, dev server on port 4391, `JOTA_TELEGRAM_API` pointed at a small local stand-in for the Telegram API that the server's own polling loop read from):
  - Two messages from the paired chat — "Renew the car insurance" with a second line, and a photo with a caption — became inbox tasks (the second line as the description, the photo saved as `attachments/tasks/file_12.png` and embedded), committed `[telegram] …`, each answered "Added to Inbox: …"; a message from another chat got nothing.
  - The Dashboard's Inbox card appeared on its own ("2 waiting") within a poll interval.
  - A real stdio MCP process named "Claude Code" read the instructions (they mention `inbox`), `get_project('inbox')`, `get_today` (`counts.inbox: 2`), captured "Look into a standing desk" into the inbox and moved the two Telegram items to Home and Work; the commits carry `Jota-Client: claude-code`; the activity line read "Today: Claude Code made 3 changes." with "Moved task … · inbox→work" rows.
  - The card's "Move to…" picker moved the last item to Work (`[api] move_task … inbox→work (work)`) and the card hid itself; the quick-add opened on Inbox ("Inbox, Work, Home"), added "Pick up the dry cleaning" with "Added to Inbox", the card came back, and its box marked it done.
  - The photo task, now in Work, still loads its image. Projects lists Inbox like any project. No console errors from the final pages; en/vi key sets equal.

## Not yet run

- A real Telegram bot on the user's account (pairing exists from milestone 42; capture rides the same polling or webhook).
- A live Claude Code session asked to "sort my inbox".
