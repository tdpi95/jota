# Milestone 49 — Calendar feeds

Phase 5.5 of the [self-hosting proposal](../proposals/self-hosted.md), the last part of Phase 5. The user approved it together with milestone 48, including one iCalendar library as a dependency. Design: PLAN.md "Calendar feeds — milestone 49".

## What was built

- **`lib/ics.ts`**: parsing (ical.js) and expansion over a range of days in a display zone.
- **`services/schedule.ts`**: feeds in the registry, the 15-minute refresh, the cache, `getSchedule`; `routes/schedule.ts`; the scheduler started in `startServer`.
- **MCP**: `get_schedule({dateRange})` (every scope; tool count 31 → 32) and `events` in `get_today`.
- **Client**: Settings → Calendars, the day's events on the plan card, events on the Calendar page's month view, en/vi strings.

## Small design calls made while building

- **Library: ical.js 2.2** over node-ical: no dependencies of its own, so the portable download stays pure JS and small.
- **Time zones are resolved with `Intl`, not by ical.js.** It treats a `TZID` the feed doesn't define as zone-less, which many feeds rely on. Zones that aren't IANA names but are defined in the feed (Outlook's "SE Asia Standard Time") still use the feed's definition. Recurrences step in wall-clock time, and exceptions are matched by instant, so a UTC `RECURRENCE-ID` matches a zoned series.
- **The link is a secret.** It lives under its own registry key (`calendarFeeds`), because the workspace endpoints return registry entries whole. No endpoint, log line or error contains it; Settings shows the host only.
- **A feed is fetched before it's saved**, so a wrong link (a sign-in page, usually) is refused straight away.
- **Events marked private in the calendar reach assistants as "Busy"** without title or location. The app shows them in full. Not in the proposal; it follows milestone 44's rule that private content stays out of MCP.
- **Times are in the alert time zone**, the server's, not the browser's as the proposal said: one zone for the card, the Calendar page and the tools. In local mode they are the same.
- **The MCP process only reads the cache**; the app's server does the fetching. `calendars[].fetchedAt` tells an assistant how fresh it is.
- **Not handled**: `RANGE=THISANDFUTURE` changes (Google and Outlook export a new series instead).

## Verified

- `npm test -w server`: `lib/ics.test.ts`, `services/schedule.test.ts`.
- Live (scratch workspace, a local feed server, a real MCP process, 2026-12-22): a non-calendar link was refused; the feed showed on the plan card and Calendar page with an 08:00 New York call at 20:00 and the excepted day empty; `get_schedule` and `get_today` returned the same events with the private one as "Busy"; the link appeared in no response; with the feed server stopped, events stayed and Settings said why.
- **Still open**: a real Google Calendar secret link, which needs the user's account.
