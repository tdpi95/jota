# Milestone 34 notes (Task reminders)

[← back to PROGRESS.md](../../PROGRESS.md)

Requested by the user (2026-10-05): "add task reminder". It was not in PLAN.md, so three forks were confirmed with `AskUserQuestion` before building:

- **Storage**: a new `@remind(YYYY-MM-DDTHH:MM)` token, not reminders derived from `@due` at a global time.
- **After firing**: the token is removed from the file (one `[reminder]` commit per fire), not kept and tracked in `.jota/cache`.
- **Scope**: skip done tasks, MCP `create_task`/`update_task` support, a Snooze action on the notification, and a bell badge in task lists.

## What changed

- `types.ts`: `Task.remind`. `lib/markdown/taskLine.ts`: the token goes right after `@priority`. `normalizeRemindValue` is shared by the parser (lenient: invalid → `null`) and the service (strict: invalid → 400). It drops seconds and rejects impossible dates such as Feb 30.
- Index: `tasks.remind`, using the usual try/catch `ALTER TABLE` plus a `source_mtime = 0` backfill. `queryDueReminders` finds not-done tasks with `remind <= now`.
- `services/tasks.ts`: `normalizeRemind`, `listDueReminders` and `markTaskReminderFired` (a compare-and-clear on the expected value).
- Routes: `GET /api/tasks/reminders/due?now=`, and `POST /api/projects/:slug/tasks/:taskId/reminder/{fired,snooze}`, both committed with origin `reminder`. `POST`/`PATCH` task bodies accept `remind`.
- MCP: `remind` on `create_task`/`update_task`.
- Electron `reminder.ts`: `checkTaskReminders` runs on every tick, before the journal check and independent of its early returns. `liveNotifications` keeps notifications referenced so their handlers survive GC, which now also covers the journal notification. `i18n.ts` has the snooze and summary strings (en + vi). `main.ts` sends a click to `/projects/<slug>?task=<id>`.
- Client: `ReminderBadge`, a `datetime-local` field in `TaskForm` with Clear and a hint, and the badge in `TaskRow`/`TaskDetailView`. `ProjectDetailPage` also accepts `?task=` for its highlight, because the notification click is a full `loadURL` that can't carry router state. The `datetime-local` input was added to the `.form-field` input styles, plus i18n.

## Decisions and gotchas

- Clear first, notify second. If the clear fails or is refused (rescheduled, now done), nothing shows. This is what prevents a refire on the next tick, and it means a stale index can never wipe a newer value.
- More than 3 reminders due in one tick (e.g. after a long sleep) collapse into a single summary notification that opens the Dashboard.
- Notification `actions` render only on macOS and Windows (Electron's own platform limit). On Linux, the user's platform, the notification is click-only, so Snooze isn't available there. The click opens the task, whose form can re-set the reminder.
- Firing doesn't check the task's own status beyond done: a `doing` task still gets its reminder.
- A done task's token is left in the file. If the task is reopened with a past reminder, it fires on the next tick.

## Verified live

The isolated scratch server (`HOME` pointed at a scratch dir, port 4199, a scratch client build served through `CLIENT_DIST_DIR`) never touched the user's running dev session on 5173/4174.

- **REST**: created tasks with past, later-today and tomorrow reminders, and confirmed the file tokens and order. A bad `remind` and a bad `now` both returned 400. The due query returned only the past one.
- **Fire and snooze routes**: a stale-value fire returned `cleared:false`, the matching one returned `true`, the due list was then empty, and git showed `[reminder] reminder_fired …`.
- **Browser**: the badges showed muted `11:14`, `14:19` and `Oct 6 09:00` (the latter wrapped, which led to the `nowrap` fix). `?task=` highlighted the task and was stripped from the URL. The edit form was prefilled, and changing it to Oct 6 18:45 landed in the file.
- **Electron**: compiled `electron/` into a scratch outDir and ran the real `reminder.js` under Electron with `Notification.prototype.show` patched to log and then emit `click` and `action`, as in milestone 17. Over two ticks it showed exactly one notification (`Call the bank` / `Errands` / `Snooze 10 min`). The click callback got `errands t_52213a`. Snooze re-set `@remind` to fire time + 10 min, with commits `[reminder] reminder_fired` then `[reminder] update_task`. A done task with a past reminder was skipped and its token left in place.
- **Not exercised live**: the >3 summary notification, and a real OS notification banner.

`npm test -w server`: 241 pass.
