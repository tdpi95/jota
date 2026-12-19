# Milestone 45 — Daily plan

Phase 5.1 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "start next phase". Design: PLAN.md "Daily plan — milestone 45".

## Decisions taken with the user (2026-12-19)

- **Where the plan lives**: a `## Plan` section in the day's journal entry (the proposal's recommendation), not a `plan` frontmatter field.
- **Scope of this session**: 5.1, then 5.2 (milestone 46). 5.3–5.5 and their open choices (the reserved `inbox` project, the `@every(...)` token) wait for their own milestones.

## What was built

- **`lib/markdown/planSection.ts`**: `extractPlan`, `replacePlan`, `withoutPlan`, `planTaskIds`. Line-based, fence-aware, CRLF-tolerant; the heading line is kept as written.
- **`services/journal.ts` `setDailyPlan`**: the one write path for both front doors (only MCP calls it today; the app edits the plan in the journal editor).
- **`services/today.ts` `getToday`** and **`routes/today.ts`** (`GET /api/today?date=`).
- **MCP** (`mcp/tools.ts`): `get_today` (read-only, every scope), `set_daily_plan` (write scope), one more sentence in `MCP_INSTRUCTIONS`.
- **`services/recall.ts`**: the briefing's journal first line skips the plan section.
- **Client**: `components/DailyPlanCard.tsx` on the Dashboard under the greeting; `renderMarkdown.ts` gained an opt-in `checkboxes` for task chips (a real `<button role="checkbox">` in front of the chip, so it works from the keyboard, rather than a click on the 9px status dot); `useWikilinkPreview(text, {checkboxes})`; `api.getToday`, `Today` types; en/vi strings (key sets equal); CSS.
- **Docs**: `docs/assistant-routines.md` (morning brief, end-of-day wrap-up), a README bullet, tool count 28 → 30.

## Small design calls made while building

- **The plan ends with `---`.** The first version ended the section only at the next `#`/`##` heading, as plain markdown would. A test showed the problem: a plan written at the top of an empty day, then journal text written under it, made that text part of the plan, and the next `set_daily_plan` would have deleted it. Now a thematic break also ends the plan, and writing a plan adds `---` after it unless a heading already follows. In a plain editor it reads as "the plan, a rule, then the day".
- A new plan goes at the **top** of the body, the old body following after the `---`.
- `get_today`'s `previousDay` is the last day *with text* before the date (weekends, days off), not strictly yesterday.
- Without a plan, the card shows counts, not the task lists: the Dashboard's own buckets are right below it.
- `missing` in `get_today`'s plan covers both deleted tasks and tasks an agent can't see, so a private task's existence isn't revealed.
- Task ids are `t_` + 6 hex characters in practice; the plan's link pattern accepts any `t_[A-Za-z0-9]+`.

## Verified

- `npm test`: 344 pass, 0 fail (11 in `planSection.test.ts`, 8 in `mcp/today.test.ts`; `tools.test.ts`'s tool list updated).
- `tsc --noEmit` clean for server and client; `npm run build -w client` clean.
- **Real stdio MCP process** (`node --import tsx src/mcp/index.ts`, scratch `JOTA_HOME`/`JOTA_WORKSPACE`, a client named `claude-code`): instructions mention `get_today`; `get_today` bucketed 1 overdue / 1 due today / 1 doing and found the previous day; `set_daily_plan` wrote the file below and committed `[mcp:set_daily_plan] set_daily_plan 2026-12-19`; `get_today` then returned the three tasks with their status.

  ```markdown
  ## Plan

  1. [[t_46f9fd]] — due today, high priority
  2. [[t_d3e247]] — overdue since Dec 1
  3. [[t_0ff70e]] — keep it moving

  Lunch walk at 12:30.

  ---
  ```
- **App, in the Browser pane** (dev server on the same scratch home, port 4391): the card showed the plan with live chips; ticking "Write the quarterly report" struck it through and emptied the Due today bucket; completing "Review the onboarding draft" from the Doing bucket turned its chip's box to done; "Edit in journal" opened the day with the plan as plain markdown; with the plan cleared, the card read "1 overdue" with the hint, and "Show a prompt to use" showed the prompt and Copy. No console errors from the final pages.

## Not yet run

- A live Claude Code session on the user's account calling `get_today` then `set_daily_plan` on its own when asked to plan the day.
- A scheduled (unattended) morning brief.
