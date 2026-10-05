# Milestone 36 notes (Greetings and quotes)

[← back to PROGRESS.md](../../PROGRESS.md)

Requested by the user (2026-10-05): "add greetings and quotes feature. randomly show greetings based on time or a quote on dashboard. next to the quote is refresh and save to journal buttons. if user doesn't click refresh, show 1 quote a day. show quotes based on user's language. use my dataset files." The datasets were `~/Documents/Code/Dataset/quotes/quotes-en.jsonl` (2,506 lines) and `quotes-vi.jsonl` (500 lines). Design summary in PLAN.md, "Greetings and quotes — milestone 36".

## Build

- **Server**:
  - `services/journal.ts`'s `appendToJournalBody` plus the `POST /api/journal/:year/:date/append` route. It trims the body's trailing whitespace, adds a blank line, then the block. If the body already contains the block, it's a no-op. Empty text gets a 400.
  - The `DailyQuotePick` type and `dailyQuote?` registry field (`lib/workspaces.ts`), `get/setDailyQuotePreference` (`services/workspaces.ts`), and `GET/PUT /api/preferences/daily-quote`. The PUT accepts `null` or `{ date: YYYY-MM-DD, language, index ≥ 0 }`, and anything else gets a 400.
  - Tests: two in `journal.test.ts` (create/append/idempotent with no extra commit; empty text rejected) and one in `workspaces.test.ts`.
- **Client**:
  - `client/src/data/quotes/quotes-{en,vi}.jsonl` are byte-for-byte copies of the user's files.
  - `lib/quotes.ts` has `loadQuotes` (dynamic `import(...?raw)`, so Vite emits `quotes-en-*.js` ≈ 661 kB / 222 kB gzip and `quotes-vi-*.js` ≈ 151 kB as separate lazy chunks), `dailyQuoteIndex` (FNV-1a of the date), `randomQuoteIndex`, `quoteMarkdown`, and `greetingSlot`.
  - `components/DashboardGreeting.tsx` is mounted in `DashboardPage` between the header and the Pinned section. While the quote list loads it shows an empty placeholder of the same height. If the list or the preference fails to load, it falls back to a greeting.
  - i18n: `dashboard.greeting.{morning,afternoon,evening,night}` (four variants each) and `dashboard.quote.*`, in en + vi. CSS: `.dashboard-greeting`, `.dashboard-quote*`, and `.quote-action-btn` in `app.css`.
- **Length cap**: about 10% of quotes are over 300 characters, and the longest is ~3,900. They're left out of the pool because a daily pick landing on a multi-paragraph passage would take over the Dashboard. The cap is the single `MAX_QUOTE_LENGTH` constant.
- **Refresh index**: the stored `index` points into the filtered list for that language. Changing `MAX_QUOTE_LENGTH` would only remap that day's refreshed pick.

## Verified live (2026-10-05)

I didn't touch the user's running `jota-dev` session (:5173/:4174). Testing ran against a separate instance: the built client served by the server on :4199 via a temporary `.claude/launch.json` entry (removed afterwards), with a throwaway `HOME` and a scratch workspace.

- At 17:09 local, greeting mode showed afternoon variants ("Good afternoon.", "Hope your day is going well.", …).
- Over 40 Dashboard remounts, 21 showed a quote and 19 a greeting.
- Quote mode showed the day's quote with Refresh and Save buttons next to it.
- Save wrote a `> “…”` / `>` / `> — Mitch Albom` block to `journal/2026/2026-10-05.md` with one `[api] append_journal_entry 2026-10-05` commit. The button then switched to "Saved to today's journal".
- Refresh stored `{ date: 2026-10-05, language: en, index: 757 }` and showed a different quote (Margaret Atwood). After further remounts, quote mode still showed that pick.
- After switching the language to `vi`, I saw Vietnamese greetings and a Vietnamese quote. That was the daily default, because the stored pick was for `en`. Dark theme renders correctly.
- `tsc --noEmit` is clean for client and server, `npm run build -w client` passes, and `npm test` passes (251).
