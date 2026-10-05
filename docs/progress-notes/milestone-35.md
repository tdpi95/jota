# Milestone 35 notes (Auto sync)

[← back to PROGRESS.md](../../PROGRESS.md)

Requested by the user (2026-10-05): "add auto sync feature". It was not in PLAN.md, so four forks were confirmed with `AskUserQuestion` before building:

- **Trigger**: a timer only. Not also "shortly after local changes", and not also "when a workspace opens" (though an app that was off past the interval syncs on its first tick anyway, see below).
- **Providers**: both git-remote and WebDAV, through one provider-agnostic scheduler.
- **Where it runs**: the server process, so it keeps syncing from the tray with the window closed.
- **Conflicts**: skipped (never auto-resolved, as before) plus a native notification.

## What changed

- `lib/workspaces.ts`: `WorkspaceEntry.autoSyncMinutes?: number | null`.
- `services/autoSync.ts` (new): `getAutoSyncStatus`, `setAutoSyncInterval` (only `5 | 15 | 30 | 60 | null`), `runAutoSync` (pull then push for the active provider), `tick` (the due check), `startAutoSyncScheduler` (a 60 s `unref`'d interval), and `getLocalChangeAt`. In-memory per-workspace state: running flag, last attempt, last run, the conflicts the last successful run reported (for `newConflicts`), and when a run last changed local files.
- `routes/autoSync.ts` (new): `GET/PUT /api/vault/auto-sync`. `index.ts` mounts it and starts the scheduler in `startServer`, stopping it on the server's `close`.
- `lib/sync/gitRemote.ts`: `push`/`pull` take `{unattended}` (non-interactive git env + 120 s timeout); `services/sync.ts` passes it through.
- `lib/sync/lock.ts` (new): `withSyncLock`, used by `services/webdavSync.ts`'s push, pull and conflict resolve.
- `routes/vault.ts`: `GET /api/vault/head` also returns `syncedAt`; `VaultChangePoller` refetches when either it or the hash changes.
- Electron: `notify.ts` (new; `keepAlive`/`fetchJson` moved out of `reminder.ts`), `syncNotifier.ts` (new), sync-conflict strings in `i18n.ts` (en + vi), wired in `main.ts` with a click that opens `/settings`.
- Client: `AutoSyncField` (an Off / 5 / 15 / 30 / 60 min radio row plus the last run's result) in both provider panels once that provider is active; `getAutoSync`/`setAutoSync`; `AutoSyncRun`/`AutoSyncStatus` types; `.sync-auto` CSS; en/vi strings (481 leaf keys each).

## Decisions and gotchas

- **Due rule**: interval elapsed since `max(last attempt, provider lastSyncedAt)`. Counting failed attempts stops a dead remote from being retried every minute. Counting `lastSyncedAt` means a manual Push/Pull resets the clock. Because attempts are in memory, the first tick after an app start syncs whenever `lastSyncedAt` is older than the interval.
- **Git conflict skips the push**: after an aborted merge, local is behind the remote, so the push would only fail as non-fast-forward.
- **Notify once per new conflict, per launch**: `newConflicts` is the diff against the previous *successful* run, so a failed run in between doesn't make an old conflict look new. The in-memory state resets with the server, so each app launch announces still-unresolved conflicts once.
- **No notification on failure**: an offline laptop would get one every interval. Errors show in Settings only.
- **WebDAV pulls make no commit**, which `VaultChangePoller` couldn't see; that's what `syncedAt` on `/vault/head` is for. A failed WebDAV run sets it too (the pull half may already have written files), which at worst costs one extra client refetch.
- **Test bug found on the way**: `webdav-server`'s `start(0, …)` treats port 0 as unset and listens on its default 1900. `webdav.test.ts` only worked because it was the only file doing that. With a second file it hung the whole suite (the second start never calls back). Both test files now serve `davServer.executeRequest` from their own `http.createServer().listen(0)`.
- Only the active workspace is auto synced, the same scope as the daily reminder.

## Verified live

Ran on an isolated scratch stack: `HOME` set to a scratch dir, port 4199, the built client served through `CLIENT_DIST_DIR`, a local bare repo as `origin`, and a second clone acting as "the other device". The user's real config and their running app were never touched.

- **Settings**: the Auto sync row appears in the Git remote panel once a remote is set. Clicking "5 min" persisted `intervalMinutes: 5`.
- **Scheduled run**: the other clone pushed `notes/from-other.md`, and a local task "Buy milk" was created through the API. About 5m50s after the last manual push (the interval rounded up to the next minute tick), a run with `ok: true, changedLocal: true` pulled the note in and pushed the task (the other clone's `git pull` then had `[api] create_task` plus a merge commit). `/notes` listed the pulled note, and Settings showed "Last auto sync … 2:09 PM".
- **Conflict run**: the same task line was edited on both sides. The next run returned `conflicts` and `newConflicts` both `["projects/errands.md"]`. The local file kept "Buy whole milk", the working tree was clean (merge aborted), and the remote head was still the other device's commit (no push). Settings changed by itself on its next poll to "1 file skipped because of a conflict", with the file listed.
- **Electron**: compiled `electron/` into a scratch outDir and ran the real `syncNotifier.js` under Electron against the scratch server, with `Notification.prototype.show` patched to log and then emit `click`. Over the two runs it showed exactly one notification ("Sync conflict" / "projects/errands.md changed on both this device and the server. Open Settings to resolve it."), and the click callback fired (→ `/settings`).
- **Not exercised live**: a WebDAV auto run through the UI (it's covered by `autoSync.test.ts` against a real `webdav-server`), a real OS notification banner, and the unattended-git env against a real credential-prompting remote.

`npm test -w server`: 248 pass. `npx tsc --noEmit` clean for server/client/electron. `npm run build -w client` clean. `en.json`/`vi.json` have 481 leaf keys each.
