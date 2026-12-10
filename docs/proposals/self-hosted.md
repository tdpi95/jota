# Proposal: self-hosted jota (web UI from anywhere + remote AI assistants)

> **Status: draft, not adopted.** Nothing here is in [PLAN.md](../../PLAN.md) yet. Several points below reverse or extend settled decisions (marked **⚠ reverses a settled decision**) and need an explicit yes before they go in. Once agreed, the adopted parts move into PLAN.md as milestones 40+ and this file is deleted or kept as history.

## Goal

1. Run jota on a machine you control (home server, VPS, NAS) and use it from any browser — laptop, phone, work machine — with no Electron install needed.
2. Let remote AI assistants (ChatGPT, Claude.ai / Claude mobile, and anything else that speaks **remote MCP**) read and write the vault, with the same git-backed undo net the local MCP server has today.
3. Make jota the shared, long-term **memory** of those assistants: they recall who you are, what you're working on and what was decided, and save new facts back, all as markdown you can read, edit and undo (Phase M).
4. Make the Dashboard the daily screen for work and life, with assistants planning the day, sorting captured items and reporting what they changed (Phase D).
5. Keep everything that makes jota jota: markdown is the only source of truth, the SQLite index is a rebuildable cache, every write is a git commit tagged by origin, business logic lives in `services/*.ts`.

Non-goals (v1): multiple user accounts, sharing a workspace with other people, a hosted SaaS, replacing the Electron app.

## Where the code stands today (what makes this easier or harder)

Easier than it sounds:

- The server already runs headless: `server/src/index.ts` has `startServer`, serves the built client when `CLIENT_DIST_DIR` is set, and falls back to `index.html` for client routes. Electron just spawns it.
- The client already works without Electron: `client/src/lib/jotaBridge.ts` returns `null` outside it, and the folder picker, attachment opening, launch-at-login, and desktop-entry UI all degrade on that.
- MCP tools are already transport-independent: `registerTools(server, defaultWorkspace)` in `server/src/mcp/tools.ts` takes any `McpServer`. Only `mcp/index.ts` knows about stdio.
- Auto sync already runs in the server process (`startAutoSyncScheduler`), not Electron.
- Service writes are synchronous (`fs.*Sync`, sync git). Inside one Node process, two requests can't interleave mid read-modify-write. In server mode, REST and MCP share one process, so the file race from milestone 22 can't happen there (stale edit forms still can, see Phase 3).

Harder:

- **No authentication at all.** `app.use(cors())` with no options allows every origin. That's acceptable only because the server binds to `127.0.0.1`. Exposing it as-is would hand the vault to anyone who reaches the port.
- **Pre-existing local hole:** the wildcard CORS also means any website open in the user's browser can `fetch('http://127.0.0.1:<port>/api/...')` and read or write the vault today. The packaged app's random port makes this harder, not impossible (ports are scannable). Worth fixing regardless of this proposal (Phase 0).
- **One global "active workspace"** in `~/.jota/config.json`, read by every route through `getActiveWorkspaceOrThrow()`. With a phone and a laptop open at once, switching the workspace on one switches it on the other.
- **Reminders live in Electron.** The daily journal reminder and `@remind(...)` task reminders are computed and shown by `electron/src/reminder.ts`, on purpose (PLAN.md: the server never decides local time). A headless server has no notification center and needs a time zone.
- **Absolute paths everywhere.** The web UI can register any folder path (`POST /api/workspaces {path}`). On a server that must be confined to a data directory.
- **The UI is desktop-sized.** No responsive/mobile layout, no PWA manifest.
- **Uploads are unbounded.** `multer({ storage: memoryStorage() })` has no size limit.
- **WebCrypto needs a secure context.** Encryption (milestone 31) uses WebCrypto in the renderer, which browsers only expose over HTTPS (or `localhost`). Plain-HTTP LAN access would break encrypt/decrypt.

## Shape of the solution

One codebase, two run modes, chosen at startup:

| | `desktop` (today, unchanged) | `server` (new) |
|---|---|---|
| Launched by | Electron main process | `node dist/index.js` / Docker |
| Bind | `127.0.0.1`, random port | `JOTA_HOST` / `JOTA_PORT` (default `0.0.0.0:4174` in the container) |
| Config dir | `~/.jota` | `JOTA_HOME` (e.g. `/data/config`) |
| Workspaces | any folder | only under `JOTA_WORKSPACES_ROOT` (e.g. `/data/workspaces`) |
| Web UI auth | per-launch secret (Phase 0) | password login + session cookie |
| MCP | stdio subprocess | stdio **and** Streamable HTTP at `/mcp`, OAuth 2.1 + personal access tokens |
| Reminders | Electron native notifications | server scheduler + Web Push (PWA) and/or ntfy/webhook |

Deployment shape: a Docker image (Node 22+ for `node:sqlite`, `git` installed, non-root user, one `/data` volume). Put it behind a TLS reverse proxy. A `docker-compose.yml` with Caddy (automatic HTTPS) is the reference setup.

**Reachability matters for ChatGPT.** ChatGPT and Claude.ai connect to remote MCP servers from their own clouds, so the `/mcp` endpoint needs a public HTTPS URL. A Tailscale-only setup works for the web UI and for local MCP clients (Claude Code, Codex CLI) but not for ChatGPT or Claude.ai. Options: a public domain behind Caddy, Cloudflare Tunnel, or Tailscale Funnel. Either way, auth (Phases 1 and 2) is mandatory before exposing anything.

## Phases / milestones

Each phase is shippable and verifiable on its own. Numbering continues from milestone 39.

### Phase 0 — Lock down the existing local server (milestone 40)

Worth doing even if nothing else here happens.

- Replace `cors()` with no CORS headers at all. The client is same-origin in packaged mode and goes through Vite's proxy in dev, so it doesn't need them.
- Reject requests whose `Host` isn't `127.0.0.1:<port>` / `localhost:<port>` (DNS-rebinding guard), and whose `Origin`, when present, isn't the app's own.
- Desktop mode: Electron generates a random secret per launch, passes it to the spawned server by env var, and sets it as a cookie on the `BrowserWindow` session. The server requires it on `/api/*`. Other local processes (and web pages) can't call the API without it. The stdio MCP server is unaffected (it calls services directly, not HTTP).
- Upload size cap on `multer` (configurable, e.g. 50 MB default).

Verify: a page on another origin can't read `/api/workspaces` (checked from the Browser pane); the Electron app still works; `npm test -w server`.

### Phase 1 — Server mode + web login (milestone 41)

- `JOTA_MODE=server`, `JOTA_HOME`, `JOTA_WORKSPACES_ROOT`, `JOTA_HOST`, `JOTA_PORT`, `JOTA_PUBLIC_URL`, `TZ`. Every `os.homedir()` default in `lib/workspaces.ts` / `services/workspaces.ts` goes through one `getJotaHome()`.
- Workspace confinement: in server mode, "New workspace" takes a name and creates `<root>/<folder>`; any path outside the root (after `realpath`, so symlinks can't escape) is rejected. The typed-path fallback in `NewWorkspaceModal` turns into a folder-name field.
- **Auth, single user:** first run shows a "set password" page (or `JOTA_PASSWORD_HASH` from env). Hash with `node:crypto` scrypt (no new dependency). Login issues an `HttpOnly; Secure; SameSite=Lax` session cookie backed by a small sessions file in `JOTA_HOME`. Every `/api/*` route except `/api/health` and the login endpoints requires it. State-changing requests also need a matching `Origin` (CSRF). Login is rate-limited. Settings gains "Sign out everywhere" and "Change password".
- Optional `JOTA_AUTH=proxy` for people who already run Authelia / Cloudflare Access / Tailscale identity headers: trust a configured header from a configured proxy IP instead of the built-in login. The OAuth server in Phase 2 still needs a "who is logging in" step, so built-in login stays the default.
- `Dockerfile` (multi-stage: build client + `tsc` server, runtime `node:22-slim` + `git`), `docker-compose.yml` with Caddy, `docs/self-hosting.md`.
- Settings hides desktop-only sections in server mode (launch at login, desktop entry, the stdio MCP snippets) based on `GET /api/system/info` → `mode`.

Verify: `docker compose up` on a scratch machine/VM; log in from a second device over HTTPS; create a workspace, task, journal entry, note with attachment; confirm files and git commits under `/data/workspaces/...`; confirm unauthenticated requests get 401; encryption round-trip works over HTTPS.

### Phase 2 — Remote MCP (milestones 42–43)

**42: Streamable HTTP transport + personal access tokens.**

- Mount `/mcp` on the same Express app using the SDK's `StreamableHTTPServerTransport`. Reuse `registerTools` unchanged. Run it stateless (a fresh `McpServer` per request, or per session id) so restarts don't strand clients.
- Default workspace for a remote client: a per-token setting ("this token targets workspace X", or "default = the first one"), replacing `JOTA_WORKSPACE`. The optional `workspace` argument from milestone 39 keeps working.
- **Personal access tokens** (Settings → "Agent access" → "Create token"): random 32-byte bearer tokens, stored hashed, shown once, with name, scope (`read`, `propose` or `write`; see Phase M's proposals), last used, revoke. These cover clients that accept a static header: Claude Code (`claude mcp add --transport http jota https://…/mcp --header "Authorization: Bearer …"`), Codex CLI, Cursor, etc.
- Git origin gets the client name: `[mcp:<client>:<tool>]` (e.g. `[mcp:chatgpt:update_task]`), so History shows which agent made a change and per-agent undo stays easy.
- Add MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). ChatGPT and Claude use them to decide when to ask the user before a call; `delete_task` / `delete_note` get `destructiveHint: true`.
- A read-only token/client only sees read tools registered (not just refused at call time), so the assistant never plans around tools it can't use.

**43: OAuth 2.1 authorization server (for ChatGPT, Claude.ai, mobile apps).**

Hosted assistants don't take a pasted bearer token in their connector UI; they run the MCP authorization flow. jota becomes its own (single-user) authorization server:

- `/.well-known/oauth-protected-resource` (RFC 9728) on the MCP resource, and `401` with `WWW-Authenticate: Bearer resource_metadata=…` on unauthenticated `/mcp` calls.
- `/.well-known/oauth-authorization-server` (RFC 8414), `/oauth/authorize`, `/oauth/token`, `/oauth/register` (Dynamic Client Registration, RFC 7591), plus **Client ID Metadata Documents** (newer MCP spec; ChatGPT's docs list CIMD, DCR, and pre-registered clients). PKCE (S256) required. Audience/resource-bound access tokens. Short-lived access tokens + rotating refresh tokens. Redirect URIs must be HTTPS or loopback.
- `/oauth/authorize` reuses the Phase 1 login, then shows a consent page: client name, redirect host, requested scope (read / propose / write), target workspace(s). Approving records a grant.
- Settings → "Connected agents": every grant and token, its scope, last used, and revoke.
- Implementation: start from the SDK's server-side auth helpers (`mcpAuthRouter`, `requireBearerAuth`, an `OAuthServerProvider` backed by a small JSON or SQLite store in `JOTA_HOME`, **not** the per-workspace index, since grants aren't vault content). Verify the helpers' current API before building; if they don't fit, it's a modest hand-written module.

Verify 42: Claude Code connects with a token over HTTPS; read tools work with a read token; writes are refused with a read token and show up in git as `[mcp:<name>:…]` with a write token; revoke cuts it off immediately. Verify 43: add jota as a custom connector in ChatGPT and in Claude.ai; complete the OAuth flow; list open tasks, create a task, see it in the web UI and in History; revoke the grant in Settings; confirm the next call fails and the assistant is prompted to reconnect.

### Phase 3 — Concurrent-write safety (pull milestone 22 forward)

Milestone 22 was deferred because one person on one machine rarely races themself. Self-hosting changes that: the same person on two devices plus ChatGPT plus Claude can all write. In-process interleaving can't happen (sync writes, one process), but these can:

- **Stale edit forms:** `TaskForm` resubmits every field, so an agent's change made while the form was open gets silently reverted. Fix with optimistic concurrency: each task/note/journal/project response carries a version (file mtime+size, or a content hash); `PATCH`/`PUT` sends `If-Match`; a mismatch is a `409` the UI turns into a "changed elsewhere — reload / overwrite" prompt. MCP updates use the same check with an optional `expectedVersion`, and the tool error tells the model to re-read.
- **Autosave overwrites** in the journal/note editor from another device: same version check, plus the existing "out-of-band vault change" poller refetching.
- A stdio MCP server running on the same host alongside server mode would reintroduce the cross-process race. Document "use `/mcp` in server mode".

This is still milestone 22's call. The proposal only argues it must land before Phase 2 ships write access to hosted assistants.

### Phase 4 — Reminders without Electron (milestone 44)

**⚠ reverses a settled decision:** "the server never decides what local time it is." In server mode it has to, so:

- A `timeZone` preference (IANA name, default from `TZ`, editable in Settings, pre-filled from the browser's `Intl.DateTimeFormat().resolvedOptions().timeZone`). `@remind(YYYY-MM-DDTHH:MM)` and `reminderTime` keep their zone-less format on disk and are interpreted in that zone. The grammar doesn't change.
- Move the reminder tick logic out of `electron/src/reminder.ts` into a server service (`services/reminders.ts`) that both modes can use. In desktop mode, Electron keeps showing the native notification by consuming the same service, so behavior there doesn't change.
- Delivery in server mode, pluggable:
  - **Web Push** (VAPID keys generated on first run, subscriptions per browser/device in `JOTA_HOME`). Needs the PWA manifest + a service worker. Works on desktop browsers and Android; on iOS only for a PWA added to the home screen (iOS 16.4+). Snooze becomes a notification action where the platform supports it.
  - **ntfy / generic webhook** as a simple fallback (one URL in Settings), and the natural place to plug in a Zalo bot later.
- Auto-sync conflict notifications (`syncNotifier.ts`) go through the same delivery channel.

Verify: a task reminder set from the phone fires a push on the phone at the right local time with the server in UTC; the daily journal reminder skips when today already has a body; desktop mode unchanged.

### Phase 5 — Browser and mobile UX (milestone 45)

- Responsive layout pass: collapsible sidebar, single-column Dashboard/Kanban on narrow screens, touch targets, the CodeMirror editor on mobile keyboards. Check the `design/` canvas first, since it's the visual source of truth.
- PWA: manifest, icons, service worker (shell caching only; no offline writes in v1, since offline edits would need a sync/merge story).
- **Active workspace per device instead of global** (see decision 3): the client sends `X-Jota-Workspace: <id>` on every request (kept in `localStorage`, URL-addressable later), and routes resolve it via the milestone-39 `resolveWorkspaceRef` instead of `getActiveWorkspaceOrThrow()`. Desktop mode can keep the registry's `activeWorkspaceId` as the fallback. Device-specific preferences (tabs, view modes) move to per-device storage; vault-level ones stay in config.
- Attachments open in a new tab / download (already the no-bridge fallback); check PDFs and large images on mobile.
- Keyboard shortcuts that collide with browser shortcuts (Cmd/Ctrl+T, Cmd/Ctrl+W, Cmd/Ctrl+1..5 switch browser tabs) need browser-mode alternatives.

### Phase M — jota as the AI assistants' memory (milestone number assigned when adopted)

Goal: any connected assistant (ChatGPT, Claude, Claude Code, Codex) starts a conversation already knowing who you are, what you're working on and what was decided before, and saves new durable facts back. One memory, shared by every assistant, stored as markdown you can read, edit and undo. No AI model change is needed: this is data plus MCP tools, and works with any MCP-capable assistant.

**This phase doesn't depend on self-hosting.** Over the existing stdio MCP server it already works for Claude Code / Claude Desktop / Codex on this machine. Phases 1–2 are what let ChatGPT and the phone apps reach it. It can be built before, after or between the other phases.

**Most of the vault is already memory.** Projects, tasks (with status, priority, due dates), journal entries and notes are exactly the "what is this person doing" context an assistant lacks. What's missing is (1) a home for durable facts that aren't tasks, journal entries or documents, (2) tools shaped for recall instead of CRUD, and (3) something that makes the assistant actually use them.

#### 1. Storage: a `memory/` content type

One small markdown file per fact at `<workspace>/memory/<slug>.md`, a fifth content type alongside projects, tasks, journal and notes:

```markdown
---
type: preference          # profile | preference | fact | decision | reference
description: "Prefers short answers with a recommendation, not a survey of options"
created: 2026-12-10T09:15:00Z
updated: 2026-12-10T09:15:00Z
source: chatgpt           # who wrote it: the OAuth client / token name, or "user"
tags: [communication]
supersedes: null          # slug of an older memory this one replaces, if any
validUntil: null          # optional YYYY-MM-DD after which recall stops returning it
status: active            # active | pending (a proposal awaiting your approval)
---

Optional longer body: context, why, examples. Plain markdown, may contain
[[wikilinks]] to projects, notes, tasks and journal days like any other body.
```

- **Why its own folder rather than notes with a `kind: memory` field:** notes are your documents; agent-written facts would clutter the Notes list and pinned/search views, and "load every memory" couldn't be scoped cheaply. The note *code* is the template though: same slug rules (auto-suffix on create, explicit rename), same frontmatter parser leniency, same lazy-index-on-reconcile, same `RawFileRepair` for broken files, same git commit per write. Expect most of `services/memory.ts` to mirror `services/notes.ts`.
- **`description` is required and one line.** It's what the recall briefing lists, so an assistant can see every memory at a glance without reading every body. A write without one is a 400 with a "give a one-line description" message the model can act on.
- **`source`** is set by the server from the caller (OAuth client name, token name, `mcp` for stdio, `user` for the UI), never trusted from tool input.
- **`supersedes`:** updating a fact in place is the default (`update_memory`); `supersedes` is for when the old fact should stay visible as history (e.g. a reversed decision). A superseded memory drops out of recall but keeps its file.
- **`validUntil`** (borrowed from Zep/Graphiti's time-aware facts): for facts with a natural end ("on parental leave until March", "using the staging DB while prod migrates"). After that date the memory drops out of `recall` without anyone deleting it, and the Memory page shows it as expired. Supplied by the assistant or by you; a plain local date, like `@due`.
- **`status: pending`** marks a proposal from an assistant whose grant has `propose` scope (see "Proposals" below). It's a real file, so a pending memory is still plain, hand-editable markdown; it just isn't returned by `recall` until approved.
- **Index:** a `memories` table + `memories_fts` (FTS5), same pattern as `notes`/`notes_fts`, and `'memory'` added to `SearchContentType` so `search_everything` and `/api/search` include it. Bodies are indexed with encrypted tokens stripped, like notes and journal.
- **UI:** a "Memory" page listing memories grouped by `type`, filterable by `source` and tag, with inline edit and delete (deleting is a normal git-revertible commit). A badge on each item shows which assistant wrote it. This is the "what does the AI think it knows about me" review screen.

**⚠ needs a yes:** this adds a content type, so per CLAUDE.md it needs explicit approval and a PLAN.md "Storage format" entry, with parser and serializer landing together plus a round-trip fixture.

#### 2. Tools shaped for recall

New MCP tools (all thin wrappers over a new `services/memory.ts` and the existing services, per the "one implementation" rule):

- **`recall()`** with no query: one compact briefing for the start of a conversation, size-capped (e.g. ~2–4k tokens) so it's cheap to call every time:
  - every non-superseded memory as `type · description` (bodies left out), `profile` and `preference` first;
  - active projects (name, group, one-line description);
  - today's doing and due/overdue tasks, plus the count of other open ones;
  - the last ~3 journal days' first lines;
  - pointers to the tools for getting more (`recall(query)`, `get_memory`, `get_project`, …).
  Over the cap, it trims oldest/least-recently-updated items first and says how many it left out.
- **`recall(query, types?, dateRange?)`**: search across memories *and* everything else (it's `search_everything` with `memory` ranked first and memory hits returning their full body).
- **`remember({type, description, body?, tags?, supersedes?, validUntil?})`**: create. Borrowed from Mem0's add/update/replace step, but with the decision left to the assistant instead of a hidden extraction model: before writing, it searches for the closest existing memories (FTS on description and body) and, if any look related, returns them without writing, with the instruction "update one of these with `update_memory`, mark it superseded with `supersedes`, or call again with `force: true` if this is genuinely new". That keeps one fact in one file instead of a pile of near-copies, and keeps contradictions visible as `supersedes` chains rather than silently overwritten.
- **`update_memory`**, **`forget`** (deletes the file; still in git history and revertible), **`get_memory`**, **`list_memories({type?, source?})`**.
- Tool annotations: `recall`/`get_memory`/`list_memories` read-only; `forget` destructive.
- REST mirrors for the Memory page: `GET/POST /api/memory`, `GET/PATCH/DELETE /api/memory/:slug`.

#### 3. Getting assistants to actually use it

MCP is pull-only: a model reads memory only if it decides to call a tool. No data model fixes that, so three layers:

- **Server instructions:** the MCP `initialize` response's `instructions` field (the TS SDK's `McpServer` accepts it) tells the client: call `recall` at the start of a conversation before answering; `remember` durable facts, preferences and decisions the user states; prefer `update_memory` over a new memory; never store secrets. Whether each host actually shows these to its model needs checking per host (Claude Code does; ChatGPT and Claude.ai to verify).
- **Tool descriptions** carry the same guidance, since every host passes those to the model.
- **User-side instructions**, documented in `docs/self-hosting.md` with copy-paste text: a line in ChatGPT's custom instructions / a Claude Project's instructions such as "At the start of every conversation, call jota `recall`." Also: in ChatGPT and Claude.ai a connector may need enabling per conversation, and their built-in memory can be turned off to avoid two memories disagreeing.

#### Privacy

Making jota the memory means hosted assistants read a lot more of the vault, and whatever they read is sent to that provider.

- **A private boundary MCP never crosses:** a `private` tag (tasks, notes, memories, journal entries) and/or a configurable list of excluded projects/note folders. Private items are left out of every MCP read, search and briefing, and an MCP write can't touch them. The web UI ignores the flag. Encrypted spans (milestone 31) already stay hidden; this covers content you don't want to encrypt but don't want to share either.
- **Per-grant scope** (Phase 2), three levels instead of two:
  - `read`: `recall` and every read tool, no writes.
  - `propose` (borrowed from Vault MCP Connector's reviewable write proposals): `remember`/`update_memory`/`forget` write `status: pending` files (an update or forget becomes a pending memory that `supersedes` the original, or a pending deletion marker) instead of changing anything active. The Memory page gets an inbox with Approve / Edit / Reject; approving is one commit, rejecting deletes the pending file. In v1 this covers memory only; task/note/journal/project writes still need `write`. Extending proposals to every content type would need a pending-change store and is a separate decision.
  - `write`: everything, as today over stdio.
  The consent screen defaults to `propose` for hosted assistants, so nothing they write takes effect without a look from you, while they can still remember things.
- `remember` refuses obvious secrets (API-key/password/token patterns) with a message to the model.

#### Later, only if keyword search turns out not to be enough

FTS5 finds "Postgres" but not "database choice". At personal scale an assistant running two or three keyword queries usually closes the gap. If it doesn't: store embeddings in the SQLite index (still a derived, rebuildable cache, so no rule changes) and make `recall(query)` hybrid lexical + vector. That's the one place a second model would enter, and it's a separate decision. Prior art suggests it will be needed eventually: nearly every memory product searches by meaning, including Basic Memory, and one self-hosted Obsidian server does it with pgvector + Ollama. A local embedding model (Ollama, or an in-process one) keeps vault text off third-party APIs, which matters more here than accuracy at the margin.

Verify: `npm test -w server` (memory parser round-trip fixture, service CRUD + duplicate check + superseded and expired (`validUntil`) filtering, pending proposals excluded from `recall` until approved, briefing size cap, private-item exclusion across every MCP read tool and `search_everything`); then live: start a fresh Claude Code session against a scratch workspace, state a preference, confirm a `memory/*.md` file appears with `source` set and a `[mcp:…:remember]` commit; start a new session and confirm the first thing it does is `recall` and it uses the preference; edit the memory in the UI and confirm the next `recall` reflects it; mark a project private and confirm no MCP tool returns it; connect with a `propose`-scope token, have the assistant remember something, and confirm it waits in the Memory inbox and only reaches `recall` after Approve. After Phase 2, repeat with ChatGPT and Claude.ai connectors and confirm all three assistants see the same memory.

### Phase D — Daily dashboard with AI assistants (milestone numbers assigned when adopted)

Goal: jota becomes the screen you open every morning for work *and* life, with assistants doing the planning, sorting and summarizing around it. The settled rule still holds: **jota never runs an AI itself** (no in-app chat, no model config). Assistants connect over MCP and do the thinking, on request or on their own schedule (Claude scheduled tasks, Claude Code `/schedule`, ChatGPT scheduled tasks). jota supplies the tools that make them good at your day and the places on the Dashboard where their work shows up. Every card below also works with no assistant at all, just with less in it.

None of these five depends on self-hosting. All work over today's stdio MCP; Phases 1–2 add phones and hosted assistants. Order within the phase: D1 → D2 → D3 → D4 → D5, but each is independent.

#### D1. Morning brief card + brief tools

- **Where the plan lives:** a `## Plan` section in today's journal entry. Plain markdown in the body, so it's hand-editable, portable and versioned like everything else; no new frontmatter field and no new file type. Tasks are referenced with the existing `[[t_xxxxxxxx]]` wikilinks (milestone 32), which already render as live task chips with status, so "today's focus" is just the first few links in the plan.
- **Tools:**
  - `get_today({date?})`: everything needed to plan a day in one call: overdue/due-today/doing tasks (with priority), today's calendar events (D5), inbox count (D3), recurring items due (D4), yesterday's journal first lines and plan, and today's plan if one exists. Phase M's `recall()` stays the memory briefing; `get_today` is the day briefing, and the server instructions tell the assistant to call both at the start of a planning conversation.
  - `set_daily_plan({date, markdown})`: replaces the content under `## Plan` in that day's entry (creating the entry or the heading if missing, leaving the rest of the body untouched). Lazy-creation rules for journal files apply. Refused if the section contains `jota-enc:` tokens it would drop, same rule as other MCP writes.
- **Dashboard card** at the top: today's plan rendered (live task chips, clickable), with an "Edit" link into the journal. Without a plan yet, it shows the deterministic part of `get_today` (overdue, due today, doing, events) and a short "ask your assistant to plan your day" hint with copyable prompt text for a scheduled task or custom instructions.
- **Docs:** copy-paste routine prompts for "morning brief" and "end-of-day wrap-up" (the latter drafts a journal entry from the day's finished tasks and agent activity, for you to edit).

Verify: unit tests for the `## Plan` section replace (absent heading, heading in the middle, other headings after it, encrypted token refusal); live: a Claude Code session calls `get_today` then `set_daily_plan`, the card shows the plan with live chips, completing a task from the card updates its chip, and the journal file reads naturally in a plain editor.

#### D2. Agent activity feed with undo

- **Data already exists:** every write is a git commit whose message starts with `[origin]` (`[api]`, `[mcp:<tool>]`, after Phase 2 `[mcp:<client>:<tool>]`, `[reminder]`). Nothing shows it across the whole workspace today, only per-file History.
- `GET /api/vault/activity?since=&origin=&limit=` over `vaultGit.getHistory` (extended with `since`/origin filtering), returning parsed `{commit, time, origin, client, tool, action, target, files}`. No new storage; hidden if git isn't available.
- **Dashboard card:** "Today: ChatGPT made 3 changes, Claude 2", expandable to the list, each row linking to the changed item, showing its diff (existing `GET /api/vault/diff/:commit`) and an **Undo** button (existing `POST /api/vault/revert/:commit`, whose conflict handling already returns a 409 with "undo the later change(s) first"). A full Activity page with filters by assistant and date.
- Proposals waiting in Phase M's Memory inbox appear here too, as "N waiting for review".

Verify: tests for message parsing (every origin format in use, including old ones) and filtering; live: make changes via the UI and two MCP clients, confirm the feed groups them correctly and Undo reverts one and refreshes the affected page.

#### D3. Inbox capture + AI sorting

- **Storage: a reserved project, not a new content type.** Inbox items are ordinary tasks in `projects/inbox.md` (created on first use, slug `inbox` reserved). Same grammar, same files, nothing new to parse, and an unsorted capture is still a readable checkbox line. Capture is fast because only the text is required.
- **Capture sources:**
  - The quick-add (Cmd/Ctrl+T) and a new mobile-friendly capture screen default to Inbox when no project is chosen.
  - **Zalo bot**: a bot token in Settings; the server long-polls Zalo's `getUpdates` (works without a public URL, so before Phase 1 too), and each message from the paired chat becomes an inbox task. Photos become attachments. Only the paired chat id is accepted. A webhook mode can replace polling once Phase 1 gives a public URL.
  - Assistants: "remind me to…" becomes `create_task` into `inbox` when the assistant can't tell the project.
  - Later, if wanted: email-in, a browser share target (PWA, Phase 5).
- **Sorting:** a new `move_task({taskId, toProject})` service (moving a task block between project files in one commit; today a task can't change project at all) plus the existing `update_task` for due/priority/tags, and `create_note` / `remember` for items that aren't tasks (then the inbox task is deleted in the same commit). An assistant asked to "sort my inbox" uses these. With Phase M's `propose` scope, its sorting waits for approval; with `write`, it applies directly and shows up in the D2 feed with Undo.
- **Dashboard card:** inbox count with the items, plus one-click manual sort (project picker) for when you'd rather do it yourself.

Verify: tests for `move_task` (task with description/checklist/doing timer moves intact, ids preserved, index and journal links still resolve, one commit); live: send a Zalo message, see it appear in the inbox card within a poll interval, ask Claude Code to sort the inbox, confirm moves and the activity feed.

**⚠ needs a yes:** the reserved `inbox` slug is a new convention, and the Zalo bot is a new integration (bot token stored like WebDAV credentials, in plain text in the registry).

#### D4. Recurring tasks and habits

- **⚠ needs a yes: a task-grammar change.** A new `@every(...)` token, placed after `@remind(...)` in the fixed write order, parser and serializer updated together with a round-trip fixture.
- **Rule syntax** (small, readable, hand-typable): `@every(day)`, `@every(weekday)`, `@every(week)`, `@every(2 weeks)`, `@every(mon,thu)`, `@every(month)`, `@every(month on 15)`, `@every(year)`; a `!` suffix means "counted from completion instead of from the due date" (`@every(3 days!)`, for "water plants 3 days after I last did"). Unknown rules read as no recurrence, lenient like `@priority`.
- **What completing one does:** in the same write and commit as the status change, the service inserts the next occurrence directly above the completed one: same text, tags, priority, checklist (unticked), description, a new id, `@created` now, `@due` the next date, and the same `@every`. The completed line keeps its `@done` and `@spent`, so history and time tracking per occurrence stay intact, and each occurrence is an ordinary task for every existing view. Same behavior whether done from the UI, Kanban drag, or MCP (one service implementation).
- **Habits:** a recurring task tagged `#habit` (no extra token). Streaks and a small done/missed strip are computed from the done occurrences in that project with the same text and rule. That match is a heuristic; if renames break streaks in practice, a `@series(...)` token is the fallback, as a separate decision.
- **Dashboard:** a Habits card for today's due `#habit` items with streaks; recurring tasks otherwise appear in the normal buckets.
- `create_task`/`update_task` take `every` (`null` clears), validated by one `normalizeEvery`.

Verify: round-trip fixture with every rule form; next-date tests across month ends, leap years, weekday rules and `!` rules; completion creates exactly one next occurrence, also via MCP; undoing the completion commit removes the occurrence it created.

#### D5. Calendar feed (read-only)

- **Source:** one or more secret ICS URLs (Google Calendar's "secret address in iCal format", Outlook's published calendar, Fastmail, Nextcloud) per workspace, stored in the registry like weather/WebDAV settings. Read-only; jota never writes to your calendar.
- The server fetches each feed every 15 minutes, caches it at `.jota/cache/calendar/` (derived, deletable), and expands recurring events with an iCalendar library (to pick when building; must handle RRULE/EXDATE and time zones). Events are not vault content and never become markdown files.
- **Shown on:** the Dashboard's brief card (today's events in a timeline next to the plan), the Calendar page (events alongside due dates and journal marks), and `get_today` / a new `get_schedule({dateRange})` MCP tool, so assistants plan around real meetings.
- Times are shown in the browser's zone; "today" for the server-side tools uses the zone from decision 4.

Verify: tests against fixture `.ics` files (recurring event with an exception, all-day event, event in another zone, DST change); live: a real Google Calendar secret URL shows today's meetings on the Dashboard and in `get_today`.

### Phase 6 (optional) — Desktop app as a client of the server (milestone 46)

The Electron app gains "Connect to a jota server…": the window points at the remote URL instead of the embedded server, and the tray/notification code consumes the server's reminder service over HTTP. One vault, every device, the desktop app just a nicer window. Alternatively keep the desktop vault separate and sync it to the server's workspace with the existing git-remote or WebDAV provider. See decision 1.

## Prior art (surveyed 2026-12)

What already exists for "AI assistant memory", by approach, and what this proposal takes from each. Comparison articles in this space are mostly written by vendors, and star counts/licences came from third-party listings, so treat specifics as approximate and check project pages before relying on them.

| Approach | Examples | How it works | Strength | Weakness for this use |
|---|---|---|---|---|
| Built into the assistant | ChatGPT memory, Claude memory | Provider extracts facts from chats, stores them, injects them into every new conversation | Reliable: no tool call needed | One silo per assistant; moving it is a manual export/paste (Claude's import is labelled experimental) |
| Memory engines for developers | Mem0 / OpenMemory MCP, Zep / Graphiti, Letta, Supermemory, Cognee | An LLM auto-extracts facts into a vector store or temporal knowledge graph; retrieval by meaning | Automatic capture, good recall by meaning, conflict handling (Mem0), time-aware facts (Zep) | Built for apps serving many users; storage isn't human-editable; no undo history |
| Markdown + MCP | **Basic Memory**; Obsidian MCP servers (several remote/self-hosted with OAuth or API key; one pgvector + Ollama; Vault MCP Connector) | Markdown files as the source of truth, an index alongside, wikilinks, MCP tools for read/write/search | Human-readable and editable, portable, works across assistants | Facts or notes only, no tasks/journal; most are early community projects |
| API-level file memory | Anthropic's API memory tool (per Anthropic's docs; not re-checked in this survey) | The model reads/writes files in a `/memories` directory whose storage the developer implements | Same files-as-memory idea | For developers building apps, not for an end user's assistants |

**Closest match: Basic Memory** (open source, AGPL): markdown files the user and AI both edit, a SQLite index, wikilinks, search by meaning, opens in Obsidian, works with Claude/ChatGPT/Codex/Cursor, with a hosted option. That's very close to Phase M's storage model. If the only goal were "assistants remember facts", Basic Memory already does it.

**What jota adds that none of the surveyed products combine:** memory *plus* the live state of your work (projects, tasks with status/priority/due dates, journal), *plus* git history with every write tagged by which assistant made it and one-click undo. An assistant that knows both what you told it and what you're actually doing today is the case for building this rather than adopting Basic Memory.

**Borrowed into this proposal:**

- **Reviewable write proposals** (Vault MCP Connector) → the `propose` scope and the Memory inbox (Phase M, Privacy).
- **Time-aware facts** (Zep/Graphiti) → `validUntil` (Phase M, Storage).
- **Add/update/replace instead of append** (Mem0) → `remember` returns the closest existing memories and steers the assistant toward `update_memory` or `supersedes` (Phase M, Tools).
- **Search by meaning, done locally** (Basic Memory; pgvector + Ollama Obsidian server) → the "Later" step in Phase M is likely real; prefer a local embedding model.
- **Both API keys and OAuth** (remote Obsidian servers, because some ChatGPT clients can't open a browser for OAuth) → Phase 2 keeps personal access tokens alongside OAuth.
- **Push beats pull** (built-in assistant memory is reliable because it's injected automatically; every MCP-based memory has to be asked for) → Phase M's server instructions, tool descriptions and user-side "call `recall` first" text.

Sources: [Basic Memory README](https://raw.githubusercontent.com/basicmachines-co/basic-memory/main/README.md), [Basic Memory on PyPI](https://pypi.org/project/basic-memory/), [Atlan: agent memory frameworks 2026](https://atlan.com/know/best-ai-agent-memory-frameworks-2026/), [Atlan: Mem0 alternatives](https://atlan.com/know/mem0-alternatives/), [Mem0 vs Letta vs Zep (DEV)](https://dev.to/plur9/mem0-vs-letta-vs-zep-which-should-you-use-for-agent-memory-1n8m), [Cognee: open-source AI memory tools](https://www.cognee.ai/blog/guides/best-open-source-ai-memory-tools-for-llm-agents-and-developers), [Claude: importing and exporting memory](https://support.claude.com/en/articles/12123587-importing-and-exporting-your-memory-from-chatgpt-and-other-ai-providers), [Remote MCP Server for Obsidian](https://forum.obsidian.md/t/remote-mcp-server-for-obsidian/117941), [Vault MCP Connector](https://community.obsidian.md/plugins/vault-mcp-connector), [Obsidian MCP with pgvector + Ollama](https://glama.ai/mcp/servers/f58d6sckf4).

## Security checklist (applies across phases)

- HTTPS only outside `localhost`; `Secure` cookies; HSTS at the proxy.
- No CORS headers on `/api`; CORS on `/mcp` and `/.well-known/*` only as the MCP spec requires.
- Security headers (CSP aligned with markdown preview's `html: false`, `X-Content-Type-Options`, `frame-ancestors 'none'`). Serve attachments with `Content-Disposition: attachment` for anything not an image/PDF, so an uploaded `.html` can't run script on jota's origin.
- Workspace paths confined to the root (`realpath` check); attachment path checks already exist, re-audit for server mode.
- Tokens and refresh tokens stored hashed; never logged; constant-time compare.
- Git history is the audit log of every write, now with the client name in the origin tag.
- Backups: `/data` volume snapshots, plus the existing git-remote/WebDAV providers pushing off-box. The planned `.jota/backups/*.zip` job (milestone 18 leftover) becomes more valuable here.
- Rate limits on login, `/oauth/token`, `/oauth/register` (DCR is open by design; cap registrations and expire unused clients).
- Private items (Phase M) are filtered in the service layer used by MCP, not in each tool, so a new tool can't forget the check; a test runs every read tool against a private fixture.

## Decisions needed before PLAN.md changes

1. **Desktop app's role.** (a) Keep it standalone and local; the server is a separate deployment, synced via git/WebDAV if wanted. (b) Phase 6: the desktop app becomes a client of your server. Recommendation: (a) for now, (b) later. Phases 0–5 work either way.
2. **Exposure.** Public HTTPS (needed for ChatGPT / Claude.ai connectors) vs. private network only (Tailscale; web UI + local MCP clients only). Recommendation: public HTTPS with built-in auth, so hosted assistants work. That's the stated goal.
3. **Active workspace per device vs. one global.** Recommendation: per device (Phase 5). Global is acceptable in early phases if you mostly use one workspace.
4. **Server-side time zone for reminders** (reverses the "server never decides local time" rule). Recommendation: yes, single configured zone.
5. **Hosted assistants' write access.** Three scopes: `read`, `propose` (memory writes wait in an inbox for your approval) and `write`. Recommendation: the consent screen defaults to `propose`; `write` is an explicit choice per grant.
6. **Pull milestone 22 (concurrent-write safety) ahead of remote write access.** Recommendation: yes.
7. **Memory storage (Phase M):** a new `memory/` content type, or notes with a `kind: memory` field. Recommendation: the new content type, so assistant-written facts don't clutter your notes and the recall briefing can load them cheaply. Adds a content type, so it needs a yes per CLAUDE.md.
8. **Private boundary (Phase M):** a `private` tag, excluded projects/folders, or both. Recommendation: both, with the tag as the everyday tool.
9. **Memory before or after self-hosting.** Recommendation: before. It works today over stdio with Claude Code / Claude Desktop, so you can find out whether the recall habit actually sticks before investing in the server, and the tool design carries over to `/mcp` unchanged.
10. **Phase D storage and grammar:** the `## Plan` journal section (D1), the reserved `inbox` project and a Zalo bot integration (D3), and the `@every(...)` task token with "next occurrence on completion" semantics and `#habit` streaks (D4). Recommendation: yes to all three; D4 is the only on-disk grammar change.
11. **Phase D placement.** Recommendation: D1 and D2 right after Phase M (they make the memory and agent access visible and trustworthy), D3–D5 after that, all before self-hosting, since each works over local stdio MCP.

## Suggested order

0 → M → D (D1 → D2 → D3 → D4 → D5) → 1 → 3 (milestone 22) → 2 (42 then 43) → 4 → 5 → (6).

Phase 0 is independently worth doing now. Phase M gives Claude Code / Claude Desktop a working memory on this machine right away, and Phase D turns the Dashboard into the daily loop around it. After Phase 1 you have a usable private web app. After Phase 2 ChatGPT and Claude.ai can use it, memory included. Phases 4–5 make it pleasant on a phone.

## Open questions to verify during implementation

- The MCP TypeScript SDK's server-side auth helpers: exact current API and whether they cover CIMD.
- ChatGPT's current requirements for custom MCP connectors (plan tier, developer-mode toggle, write-action support), which reportedly differ by plan and have changed recently.
- Which hosts pass the MCP server's `instructions` to the model (Claude Code does; ChatGPT, Claude.ai and the mobile apps to check), since Phase M's "call `recall` first" depends on it or on user-side instructions.
- Whether ChatGPT's and Claude's scheduled tasks can call MCP connectors unattended (D1's morning brief and end-of-day routines rely on that; Claude Code `/schedule` can).
- The Zalo Bot Platform's current limits for long polling and file downloads (D3).
- Which iCalendar library to use for RRULE/EXDATE and time-zone expansion (D5).
- Whether "ChatGPT Dot" (from the original request) is a distinct product with its own integration path, or a ChatGPT surface that uses the same connectors. I couldn't find a product by that name. This plan assumes it uses ChatGPT's remote MCP connectors.
