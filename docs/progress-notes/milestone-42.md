# Milestone 42 — Alerts via a Telegram or Zalo bot

Phase 2 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "start phase 2 of the self hosted plan". Design: PLAN.md "Alerts — milestone 42".

## What was built

**Server**
- `lib/alerts/clock.ts`: the alert time zone (OS in local mode; `timeZone` preference, then `TZ`, then UTC in server mode) and `zonedNow()` via `Intl`, no date library.
- `lib/alerts/strings.ts`: alert texts in en/vi, moved from `electron/src/i18n.ts`.
- `lib/alerts/store.ts`: `JOTA_HOME/alerts.json` (alerts, outbox, journal snoozes, alerts shown in-app with alerts off), atomic write, mode 600, 14 days / 300 alerts.
- `lib/alerts/bots.ts`: plain-HTTP Telegram/Zalo clients, `BotApiError` (retryable = network, 429, 5xx), token redaction, Telegram HTML rendering with inline buttons, Zalo markdown escaping and 2000-character split. `JOTA_TELEGRAM_API` / `JOTA_ZALO_API` override the API origin (tests, the live check).
- `services/alerts.ts`: the tick, the per-workspace `alertsEnabled` switch, delivery and outbox, Snooze/Done, the feed, time-zone and switch settings, and the `onAutoSyncRun` hook. Every read-modify-write of the store goes through one promise-chain lock, so a tick waiting on the network can't overwrite a Snooze that lands meanwhile.
- `services/alertBot.ts`: connect (`getMe`, then `deleteWebhook` so `getUpdates` works), pairing by 6-digit code, the receive loop (Telegram polling; Zalo only while pairing), the webhook mode switch, and `acceptTelegramWebhook`.
- `routes/alerts.ts`: `/api/alerts/{bot, bot/pairing, bot/telegram-mode, test, workspace, feed, :id, :id/snooze, :id/done}`, plus `POST /bot/telegram` mounted **ahead of** `localRequestGuard`. `GET/PUT /api/preferences/time-zone`.
- Also: `services/tasks.ts` `readTaskStatus`; `services/workspaces.ts` `markReminderFiredFor`; `lib/jotaHome.ts` `getPublicUrl`; `writeRegistry` now chmods `config.json` to 600 (it holds the token); `autoSync.ts` `onAutoSyncRun`; `index.ts` starts the scheduler and the bot with the listening server and passes it the real port for links.

**Client**
- `components/AlertSettings.tsx` (Settings → Alerts): daily reminder over REST in every mode, time zone, bot connect/pair/test/re-pair/disconnect, Telegram polling/webhook with `getWebhookInfo`, this workspace's switch with the sync warning, browser notification permission. It replaces the Electron-only reminder block and the `reminderElectronOnlyNotice` text.
- `pages/AlertLinkPage.tsx` (`/a/:alertId`), `components/AlertBar.tsx` (`?alert=`), `components/AlertNotifier.tsx` + `lib/alertNotifications.ts` (browser notifications, off inside Electron).
- `lib/tabs.tsx`: an alert link opens in a tab of its own on top of the restored tabs (see below).
- `ProjectDetailPage`: strips only `task` from the query after highlighting, not the whole query.

**Electron**: `alertNotifier.ts` replaces `reminder.ts` and `syncNotifier.ts`. `i18n.ts` keeps only the tray strings and the Snooze button label.

## Decisions made while building

- **"Done" on a task alert marks the task done.** The journal alert has Snooze and Open only, because "done" there means writing the entry.
- **The alerts switch also decides who consumes reminders.** With alerts off, an install still computes due reminders but shows each one in-app once, without removing `@remind`. Otherwise a laptop that shows a reminder first would remove the token, sync it, and the server would never send it to the bot.
- **The scheduler covers every registered workspace, not only the active one.** That's what a per-workspace switch implies, and a server has no "active" workspace in front of anyone. Each workspace's index is reconciled before the due query, since an inactive workspace's index can lag its files.
- **Telegram URL buttons only for a public https link.** Telegram rejects `http://localhost` buttons, so in local mode the link goes in the message text.
- **Pairing accepts `/start <code>`**, so the `t.me/<bot>?start=<code>` link in Settings pairs in one tap.
- **No duplicate actions across the webhook switch**: Telegram update ids are remembered (last 500), and switching to webhook first confirms what polling handled with `getUpdates(offset)`.
- **A test alert is never queued**: Settings shows at once whether it went through.

## Bugs found while verifying live (fixed)

- **Alert links lost to the tab restore.** Since milestone 38, a fresh load restores the saved tabs and replaces the URL the window opened on. That broke every `/a/<id>` link, and Electron's old notification clicks too. Now `/a/...` and any URL with `?alert=` are kept, in a new tab or the saved tab already on that page. Switching workspace from a link does a full load instead of an in-app switch, so the tab swap can't race the navigation. Typing any other URL by hand is still replaced by the saved active tab, which is milestone 38's existing behavior.
- **`?alert=` stripped on project pages**: the highlight effect navigated to the bare pathname. It now removes only `task`.
- **Pairing box text was oversized** (bare `<p>` at the page's base size), set to 13px.

## Verified

`npm test -w server`: 311 pass, 19 of them new in `services/alerts.test.ts` against a fake bot API. Type checks for server, client and Electron are clean; the client build is clean.

**Live**: the built server (`server/dist/cli/jota.js serve`) ran with `JOTA_MODE=server TZ=UTC JOTA_PUBLIC_URL=https://jota.example.com` and a scratch `JOTA_HOME`, against a fake Telegram/Zalo API (scratchpad `fakebot.mjs`: records calls, queues updates, can drop connections). The browser pane was on `localhost:4385`.
- **Pairing**: Settings → Alerts → "Use this browser's (Asia/Saigon)" saved the zone; pasting the token showed code 343191 and the t.me link. A stranger's chat sent a wrong code and a "hello": not paired. `/start 343191` from chat 777 paired it, and the bot sent "Paired with jota…". `config.json` is 600.
- **Right local time**: a task with `@remind(…T16:44)` (Saigon) didn't fire on the 09:43 UTC tick and fired on 09:44:17 UTC, with Snooze / Done / Open buttons. The token was gone from the file (`[reminder] reminder_fired`).
- **Snooze from the button**: a stranger's press changed nothing. My press set `@remind(…T16:54)`, answered "Snoozed until 16:54", and left only Open on the message.
- **Journal reminder** at 16:46: Snooze + Open. Its link opened today's journal in a new tab beside the saved Settings tab, with the alert bar. Snooze there said "Snoozed until 16:57", and it came back at 16:57.
- **Webhook**: switching in Settings confirmed `getUpdates(offset)`, then `setWebhook(https://jota.example.com/bot/telegram, secret)`, and polling stopped. With the public Host, a wrong secret or no secret got 403 and the right one 200; `/api/*` with that Host stayed 403. Done through the webhook marked the task `[x]` and answered "Marked done".
- **Switching back to polling** with a press waiting at Telegram: `deleteWebhook(drop_pending_updates: false)`, then polling picked the press up and snoozed the task to 17:05.
- **Network cut** (fake API dropping connections), then three tasks due:
  - All three plus the snoozed journal reminder went to the outbox; the retry backed off (1, then 2 minutes).
  - The open window showed the three task alerts as notifications (Notification API stubbed to record them; the browser pane blocks the real one).
  - I marked one task done while offline, then restored the API. The next retry sent one "While you were offline" message listing the other two and the journal reminder; the done task was dropped.
- **Zalo**: disconnected Telegram, connected Zalo, and got the code with no link. A stranger was ignored and my chat paired. `getUpdates` stopped (66 calls before and 12 s later).
- **Zalo alert**: a task "Buy \*oat\* milk" arrived as escaped markdown with the link in the text. That link opened the project with the alert bar, and Done there moved the task to Done.
- **Test alert** over Zalo arrived.
- **Token**: found 0 times in the server log, `alerts.json`, the vault's git history, `/api/alerts/bot` and `/api/workspaces`.
- **Sync conflict**: covered by a unit test that makes a real git-remote conflict, runs `runAutoSync` with the scheduler subscribed, and sees the alert reach the fake bot. No live run.

The user's installed jota service (port 4174, `~/.jota`) was left alone; everything ran on port 4385 with scratch folders.

## Not run yet

- Real Telegram and Zalo bots (needs the user's bot tokens; sending to a real chat should be confirmed first).
- A real webhook through a reverse proxy over HTTPS.
- Electron's native notifications (the user's AppImage wasn't started; the new `alertNotifier.ts` only type-checks).
- Real browser notifications (the browser pane blocks the permission; the notifier was checked with a stub).
