# Milestone 46 — Activity feed with undo

Phase 5.2 of the [self-hosting proposal](../proposals/self-hosted.md), built right after 5.1 in the same session (the user chose "5.1 then 5.2"). Design: PLAN.md "Activity feed — milestone 46".

## What was built

- **`lib/vaultGit.ts`**: `setCommitClient` and the `Jota-Client` trailer on `mcp:` commits; `getActivityLog` (one `git log --name-only` with subject, body and files per commit, `--since`, `-n`).
- **`mcp/tools.ts`**: `run()` sets the commit client from the connected client's name before every tool call (the name logic is shared with memory `source`).
- **`services/activity.ts`**: `parseActivityCommit` and `getActivity` (undo links, per-assistant counts, pending memory count). `routes/vault.ts`: `GET /api/vault/activity`.
- **Client**: `lib/activity.ts` (client labels such as `claude-code` → "Claude Code", start-of-day ISO, message detail, item links, when Undo applies), `components/ActivityList.tsx` (rows, diff, Undo), `components/ActivityCard.tsx` (Dashboard line), `pages/ActivityPage.tsx` at `/activity` with a tab label and icon; en/vi strings with a label per action; CSS.

## Small design calls made while building

- **Which assistant, without changing the subject.** The proposal's "ChatGPT made 3 changes, Claude 2" needs the client, which `[mcp:<tool>]` doesn't record; Phase 8 plans `[mcp:<client>:<tool>]`. A trailer in the body gives the feed the client now while every existing subject, test and History panel stays as it was. The parser reads both forms. A stdio MCP process serves one client, and tool calls run synchronously, so setting the client per call can't mix two clients up.
- Older MCP commits have no client and show as "An assistant".
- The Activity page is reached from the Dashboard card ("All activity"), not a nav item, to keep the nav as it is.
- Undo asks with the same `window.confirm` as the History panel, naming who and what ("Claude Code: Created note Gift ideas"); after an undo every query refetches, since an undo can touch any page.
- An undo row is labelled by what it undid ("Undid: Created note gift-ideas"); an undone change is struck through, marked "Undone" and has no Undo.
- Counts cover the whole period regardless of the who filter, so the Activity page's per-assistant pills come from one unfiltered call.

## Verified

- `npm test`: 344 pass, 0 fail (2 in `services/activity.test.ts`: every subject form; and a feed over real commits from two MCP clients with an undo, filters and a pending memory).
- `tsc --noEmit` clean for server and client; `npm run build -w client` clean.
- **Live** (scratch home, dev server on port 4391, the workspace from milestone 45's check): two real stdio MCP processes, `Claude Code` (add a task, set its priority, create a note) and `codex` (rename a task); `git log` showed the `Jota-Client` trailers with unchanged subjects. The Dashboard line read "Today: An assistant made 7 changes, Claude Code made 3 changes, Codex made 1 change." (the 7 are milestone 45's check, from before the trailer). "Show changes" listed them with titles and details. Undo on "Created note Gift ideas" made `Revert "[mcp:create_note] create_note gift-ideas"`, the file was gone, Notes showed 0 notes, and the row turned "Undone" without an Undo button. On `/activity`: period and who filters (Codex alone showed its one change), and Undo on "Added task Book the dentist" (a later change edits the same task) showed "Can't undo this change on its own: …" with nothing modified. No console errors from the final pages besides that expected 409.
