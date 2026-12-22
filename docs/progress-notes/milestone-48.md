# Milestone 48 — Recurring tasks and habits

Phase 5.4 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "continue phase 5". Design: PLAN.md "Recurring tasks and habits — milestone 48".

## Decisions taken with the user

- **`@every(...)` is added to the task grammar**, as proposed.
- **Habits use the `#habit` tag plus a `@series(...)` id**, not the proposal's "same text and rule" match: renaming a habit keeps its streak.
- **Scope**: 5.4, then 5.5 (milestone 49).

## What was built

- **`lib/every.ts`**: rule parsing/normalizing and date stepping (`nextOccurrence`, `firstDue`, `scheduleAfter`). Every step is counted from the base date, never from the previous step, so the 31st doesn't drift.
- **Grammar**: `@every` and `@series` in `taskLine.ts` (parser and serializer), index columns `every_rule`/`series` with a migration that re-reads files, fixture `project-recurring.md` with every rule form.
- **`services/tasks.ts`**: `every` on create/update, the next occurrence on completion, taking it back on reopen.
- **`services/habits.ts`**, `GET /api/habits`, `habits` and `every` in `get_today`; `every` on MCP `create_task`/`update_task`.
- **Client**: `EveryField` (form), `EveryBadge` (rows and task page), `HabitsCard` (Dashboard), en/vi strings.

## Small design calls made while building

- **A recurring open task always has a due date.** Without one, there is nothing to count from: it gets today, or the first day the rule names.
- **Done late skips ahead**: the next date is the first scheduled one after both the due date and the day it was done, so a daily task a week late creates one task, not seven.
- **Plain `month` from the 31st becomes `month on 31`** on the next occurrence; otherwise February would turn it into "the 28th" for good.
- **Reopening takes the next occurrence back out**, only if it is exactly as created. Without this, a mis-click on "done" leaves a duplicate.
- **A reminder isn't carried over** to the next occurrence.
- **Behaviour change: `@done(...)` is now the local date** (the alert time zone). It was the UTC date, so before 07:00 in Vietnam a task was recorded as done yesterday, which would break streaks. Existing dates are not rewritten.
- `client/src/i18n/*.json` keep string arrays on one line; a plain JSON re-dump would reformat them.

## Verified

- `npm test -w server`: `lib/every.test.ts`, `services/habits.test.ts`, `mcp/inbox.test.ts` (recurring over MCP).
- Live (scratch workspace, dev server, 2026-12-22): the card showed a 3-day streak with two missed days; ticking created tomorrow's occurrence and made it 4, unticking removed it. The quick-add refused `fortnight` and saved `3 days!`. Completing a `month on 31` task due on the 22nd created the one for the 31st, in one commit. English and Vietnamese.
