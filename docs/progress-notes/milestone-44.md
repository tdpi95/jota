# Milestone 44 — Memory for AI assistants

Phase 4 of the [self-hosting proposal](../proposals/self-hosted.md). Requested by the user: "start phase 4 of the self hosted plan". Design: PLAN.md "Storage format" → "Memory file" and "Memory — milestone 44".

## Decisions taken with the user (2026-12-19)

The proposal left three choices open, put to the user with the recommendation first; all three recommendations were taken:

- **Where memories live**: a new `memory/` folder, one file per fact, rather than notes with `kind: memory`, so assistant-written facts stay out of the Notes list, pins and note search.
- **Privacy**: a `private` tag (tasks `#private`, `private` in a note's, journal day's or memory's `tags`) *and* a per-install list of excluded projects (Settings → Agent access). MCP never reads, searches or writes either; the app ignores both.
- **Approvals**: build the inbox now, with the scope picked per MCP config by `JOTA_MCP_SCOPE` (read / propose / write, default write). Phase 8's tokens will later carry the same scope for remote MCP.

## What was built

- **Format** (`server/src/types.ts` `MemoryFrontmatter`, `lib/markdown/memory.ts`, `__fixtures__/memory-sample.md`): type, description, created, updated, source, tags, supersedes, validUntil, status, and `proposal: forget` on a pending deletion marker. Lenient: an unknown type reads as `fact`, a bad `validUntil` as none, a missing source as `user`; existing keys keep their order so the file round-trips. gray-matter quotes a description with a comma, so the fixture is written the way the app writes it.
- **Index** (`lib/index/db.ts`, `reindex.ts`, `queries.ts`): `memories` + `memories_fts(slug, description, tags, body)`, `reconcileMemories` mirroring notes, `queryAllMemories`, `queryMemoryCandidates` (FTS OR query for the duplicate check), and `memory` in `queryFullTextSearch`. `ReconcileStats` gained `memoriesScanned/Reparsed/Removed`.
- **`services/memory.ts`**: list with recall state (`supersededBy`, `expired`, `recallable`), get, create (duplicate check unless `force`), update in place (rename with `newSlug`, MCP encrypted-token guard like notes), delete, and the propose-scope pieces (`proposeUpdate`, `proposeForget`, `approveMemory`, `rejectMemory`). Secret patterns refuse every write. Slugs fold Vietnamese diacritics first.
- **`services/recall.ts`**: `buildBriefing` (capped at 12,000 characters, trims in a fixed order and reports `omitted`) and `recallQuery` (search with memory hits first, full bodies).
- **`services/privacy.ts`**: the policy (`mcpPrivacyFor` reads the registry entry by folder path), read filters for every MCP tool, write guards, and hint redaction. `getTaskSummary` gained an optional `include` filter so the counts come from one place.
- **MCP** (`mcp/tools.ts`, `mcp/index.ts`): six new tools; every existing tool now runs through `run()`, which resolves the workspace and its privacy policy and redacts "did you mean" hints. Read tools carry `readOnlyHint`, deletes `destructiveHint`. `MCP_INSTRUCTIONS` goes in the server's `initialize` result. `source` comes from the client's own name (`claude-code`), lowercased and sanitized. The startup log line also prints the scope.
- **REST**: `routes/memory.ts` (list, create — 409 with `related` —, get, patch, delete, approve, reject) and `GET/PUT /api/workspaces/active/mcp-privacy`.
- **Client**: `pages/MemoryPage.tsx` (inbox, filters, history toggle, grouped cards, inline form with the related-memories warning, `?m=<slug>` highlight), nav item + icon + Ctrl+6 + tab label, memory results in `SearchModal`, `components/AgentPrivacySettings.tsx`, the scope choice feeding all three config snippets, en/vi strings (key sets checked equal), CSS.

## Small design calls made while building

- `source` means *who wrote it last*: editing an agent's memory in the app makes it "you". Approving a proposal unedited keeps the assistant's name.
- The journal briefing walks the journal's year folders newest first instead of only this year and last (a first version missed older entries).
- A proposed update is a separate pending file that supersedes the original, so the original stays exactly as it was until approval, and rejecting just deletes the proposal.
- Approving a forget marker deletes both files in one commit (`approve_forget <slug>`).
- `upsert_journal_entry` with `linkedTasks` from an agent keeps links to tasks it can't see, so a private task's link isn't silently dropped.
- The briefing is measured as compact JSON; the MCP response is pretty-printed like every other tool, so it's about a third larger on the wire (still ~4k tokens at the cap).

## Verified

- `npm test`: 323 pass, 0 fail (15 new: 3 parser tests in `taskLine.test.ts`, 12 in `mcp/memory.test.ts`; the tool-list test in `tools.test.ts` updated).
- `tsc --noEmit` clean for server and client; `npm run build -w client` clean.
- **Real stdio MCP process** (`node --import tsx src/mcp/index.ts`, scratch `JOTA_HOME`, `JOTA_MCP_SCOPE=propose`, an SDK client named `claude-code`): 17 tools; instructions sent; the briefing listed the 2 recallable memories (the expired one left out), only the Website project (Health excluded), the overdue task (the `#private` one left out), yesterday's journal line; `remember` and `update_memory` came back pending with `source: claude-code`; a GitHub token was refused; `get_project health` → not found; `search_everything "secret"` (only in a private note) → `[]`.
- **App, in the Browser pane** (dev server on a scratch `JOTA_HOME`, port 4391): the inbox showed "Replaces …" and "New memory"; Approve made the replacement active and moved the old one to history; Edit → "Save and approve" saved the new wording and approved it; "Show 2 replaced or expired" showed both with their markers; "Add memory" with a near-copy description showed the related memory and "Save anyway", and editing the text brought back "Save" (fixed during the check); Ctrl+K "noon" found the memory and opened `/memory?m=…` with it highlighted in view; Settings: "Propose memories" added `JOTA_MCP_SCOPE` to the Claude Desktop JSON, the Codex TOML and the `claude mcp add` line; unticking Health saved `mcpExcludedProjects: []` to the scratch config. No console errors from the final pages.

## Follow-up pass (2026-12-19, second session)

- The first session's live MCP check passed a literal GitHub-token-shaped string, which the user's DLP proxy blocked (the user: "don't run or log any text contain github token"). No such literal is in the repo. `mcp/memory.test.ts` now builds its secret samples at runtime (an OpenAI-style key and, newly covered, a GitHub token) so the source holds nothing token-shaped. `npm test`: 323 pass, 0 fail.
- **Vietnamese UI, in the Browser pane** (scratch `JOTA_HOME` with `language: "vi"`, port 4391): nav "Ghi nhớ (Ctrl+6)", the Memory page, inbox ("Chờ bạn duyệt", Duyệt/Sửa/Từ chối), type filters, the add form and type choices, the near-copy warning (it matched "Thích câu trả lời ngắn gọn" to the existing Vietnamese memory), Settings → "Quyền truy cập của agent (MCP)" with the scope choice and hidden projects, and a Ctrl+K memory result ("Ghi nhớ") all read in Vietnamese.
- Fixed: the "Hidden from agents" title used a one-off bold style; it now matches the uppercase field labels around it (`.agent-privacy-title`).
- Seen, not changed: card timestamps use `formatTimestamp`, which follows the browser locale, not the UI language (so "Dec 12, 2026, 4:15 PM" in an English-locale browser). Notes, history and sync times do the same; it predates this milestone.

## Not yet run

- A live Claude Code or Claude Desktop session against a real workspace: whether the host passes the instructions on and the model calls `recall` at the start of a conversation and `remember` when told a preference. (That uses the user's own account, so it's left for them to try or approve.)
