# Milestone 43 — Retire Electron

Phase 3 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "start phase 3 of the self hosted plan". Design: PLAN.md "Desktop shell" (now a short record of what replaced each Electron job).

## What was removed

- **`electron/`**: the whole npm workspace (main process, preload bridge, tray, login item, desktop entry, alert notifier, i18n, icons, `electron-builder.yml`), and `scripts/link-latest-appimage.mjs`. `electron`, `electron-builder` and `wait-on` left the dependencies (283 lockfile entries, no other package's version changed).
- **Client**: `lib/jotaBridge.ts` and every caller. `lib/desktop.ts` now only asks the local server. New workspace's Browse… always opens the in-app folder browser. Browser notifications and the service worker no longer check for Electron. Settings lost the Electron "Launch at login" path, "Add to applications menu" and the Electron/Chromium version line. Strings `settings.launchAtLogin.label` and `settings.desktopEntry.*` are gone; `settings.desktopOnlyNotice` now says Run at login needs jota running on this computer (it shows in server mode).
- **Server**: routes only Electron called — `GET /api/tasks/reminders/due`, `POST /api/projects/:slug/tasks/:taskId/reminder/fired` and `…/reminder/snooze`, `POST /api/workspaces/active/reminder/fired`, `GET/PUT /api/preferences/launch-at-login` — and their service functions (`markReminderFired`, `get/setLaunchAtLoginPreference`; `markReminderFiredFor`, `listDueReminders`, `markTaskReminderFired` stay, the alert scheduler uses them). `launchAtLogin` left the registry type; an old config's key is simply ignored. The MCP launch info lost the AppImage path (`$APPIMAGE`, `--jota-mcp-server`, headless Chromium switches); it's now the portable launcher, compiled JS or tsx. `launcher.ts` no longer checks `ELECTRON_RUN_AS_NODE`. Comments that described Electron were rewritten.
- **Repo tooling**: the `electron-development` agent skill (`.agents/`, `.claude/skills/`, `skills-lock.json`), which only covered Electron.

Kept on purpose: `loginService.ts` still removes the Electron app's login item, menu entry and icon during `jota install` (the migration the proposal asks for), so it still names Electron.

## What changed

- **Scripts**: root `npm run dev` = `concurrently` server (`tsx watch`) + Vite; `npm run package` = server + client build + `scripts/build-local-dist.mjs` (`package:local`, `package:linux`, `package:win` are gone). `.claude/launch.json` runs `npm run dev`.
- **Dev beside an installed jota**: Vite's `/api` proxy now targets `JOTA_PORT` (default 4174), so `JOTA_PORT=4180 JOTA_HOME=/tmp/jota-dev npm run dev` runs next to the login service, which holds 4174.
- **CI** (`.github/workflows/build.yml`): on a `v*` tag, each runner runs `npm run package` with its own Node and uploads `release/local/*.tar.gz` (Linux) or `*.zip` (Windows). On Windows the archive is written with the OS's own `tar -a` (bsdtar), since the runner has no `zip`. Not run yet: needs a tag.
- **Shortcuts** (`KeyboardShortcuts.tsx`, `lib/shortcuts.ts` `altShortcutLabel`): Alt+N new tab, Alt+W close, Alt+Shift+T reopen, Alt+PgDn/PgUp cycle, Alt+1…9 jump (already), Alt+T quick-add. Matched on `event.code`, so Option on a Mac works too. The Ctrl/Cmd forms still work: in a Chromium app window or installed PWA no key is reserved, so the page gets Ctrl+W/T/N/Tab; in a regular browser tab Chrome and Firefox keep those. Tooltips (tab strip close/new, Dashboard "+ Add task") show the Alt forms. Nav (Ctrl+1–5, Ctrl+,), search (Ctrl+K) and journal (Ctrl+J) stay as they were: browsers let a page take those.
- **Docs**: CLAUDE.md (what the app is, the architecture map, commands), PLAN.md (Context, Workspaces' folder picker, "Desktop shell" rewritten as a table of replacements, "Daily reminder" and "Task reminders" in the present tense, Local mode, Alerts, attachments, weather, Tabs shortcuts, AppShell, Settings, Localization, Theming, scaffold tree, critical files, a note atop the milestone list, milestone 43), README (download and install, Alerts feature, dev, build, structure), `design/icon/README.md` (the shipped icons are now `client/public/icons/`).

## Verified

- `npm test`: 308 pass, 0 fail (311 before, minus 3 AppImage MCP tests and the launch-at-login test, plus a `JOTA_LAUNCHER` test; `markReminderFired`'s test now covers `markReminderFiredFor`).
- `tsc --noEmit` clean for server and client; `npm run build -w client` clean.
- **`npm run dev`** with `JOTA_PORT=4386` and a scratch `JOTA_HOME` (the installed service keeps 4174): server and Vite came up, `/api` proxied. In the Browser pane:
  - Settings: "Run at login" from local mode ("not available here: running from source (dev)"), no "Add to applications menu", no Electron version line.
  - New workspace → Browse… opened the in-app folder browser; a typed scratch path created the workspace.
  - Tooltips read "New tab (Alt+N)", "Close tab (Alt+W)", "+ Add task (Alt+T)".
  - Alt+N twice → 3 tabs; Alt+W → 2; Alt+Shift+T → 3; Alt+1 → first tab; Ctrl+W → 2 (still works); Alt+PageUp from the first of two tabs → the second; Alt+T → the quick-add dialog.
- **Packaged build** (`build-local-dist.mjs --out <scratch>`, not touching `release/local/`, which the installed service runs from): no file named like Electron in the bundle; the only text mention is `loginService.js`'s cleanup. Run with `bin/jota serve`, a scratch `JOTA_HOME`, port 4387 and `JOTA_TELEGRAM_API` at the milestone-42 fake bot:
  - App shell and `sw.js` served; a workspace added over the API.
  - Telegram connected, paired with `/start <code>` from chat 777.
  - A task with `@remind` at 17:40 → the message reached the chat at 17:40:16 with Snooze 10 min / Done, and the token was gone from the file.
  - Done pressed in the chat → `- [x] Water the plants … @done(2026-12-19)`, committed as `[reminder] update_task … status todo→done`.
  - Bot API cut off (`/_down`): a task create and the app shell still worked.
- **Existing install**: a copy of the real `~/.jota/config.json` read by the new registry code (no server started, so nothing touched the real vaults): all 3 workspaces, the active one and the reminder time (17:30) load; the old `launchAtLogin` key is ignored.
- Repo search: `electron` appears only in progress notes, the proposal, PLAN.md's history, CLAUDE.md's "no Electron any more", a historical line in the icon README, `loginService.ts`'s cleanup, and LICENSE ("electronic mail").

## Not run yet

- A fresh machine (download → `bin/jota install` → alerts), and real Telegram/Zalo bots (needs the user's tokens).
- Windows and macOS: the CI Windows job (zip via `tar -a`) has not run.
- The installed `jota.service` on this machine still runs the Phase 1 build from `release/local/`; it gets milestones 42–43 after `npm run package` and `bin/jota install` again.
- Whether Chrome really passes Ctrl+W/T/N to the page in an `--app` window was checked against Chromium's design (app windows reserve no keys), not by pressing them in one; the Alt forms don't depend on it.
