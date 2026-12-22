# Proposal: self-hosted jota (web UI from anywhere + remote AI assistants)

> **Status: draft. Phases 0 to 5 and Phase 6.1 are adopted** (in [PLAN.md](../../PLAN.md) as milestones 40 to 50); the rest is not in PLAN.md yet. Several points below reverse or extend settled decisions (marked **⚠ reverses a settled decision**) and need an explicit yes before they go in. Once agreed, the adopted parts move into PLAN.md as milestones 40+ and this file is deleted or kept as history.
>
> **Decided 2026-12-18:** retire Electron (decision 1). Alerts go through a Telegram or Zalo bot (decision 12). Offline desktop use is covered by running the same server locally (Phase 1). Also decided the same day: local mode has no password by default (13), the server alone sends alerts when a laptop and a server share a vault (14), the desktop download ships a portable Node runtime (15), Zalo alerts carry a link instead of reply actions and Zalo polling is used only for pairing (Phase 2), Git isn't bundled on Windows, and Firefox can install the app. The rest is still open.
>
> **Adopted 2026-12-19:** Phase 0 is built as milestone 40 (PLAN.md "Local server hardening — milestone 40"). Phase 1 is built as milestone 41 (PLAN.md "Local mode — milestone 41"), verified on Linux; macOS/Windows and a reboot test are still open. Phase 2 is built as milestone 42 (PLAN.md "Alerts — milestone 42"). Phase 3 is built as milestone 43 (PLAN.md "Desktop shell"): Electron is gone from the repo. Phase 4 is built as milestone 44 (PLAN.md "Memory — milestone 44"), with decisions 5, 7 and 8 settled below. Phase 5.1 is built as milestone 45 (PLAN.md "Daily plan — milestone 45"), with the `## Plan` part of decision 10 settled; 5.2 as milestone 46 (PLAN.md "Activity feed — milestone 46"), which records the assistant in a `Jota-Client` commit trailer until Phase 8's `[mcp:<client>:<tool>]`. Phase 5.3 is built as milestone 47 (PLAN.md "Inbox — milestone 47"): the reserved `inbox` project and Telegram capture, with the inbox part of decision 10 settled.
>
> **Decided 2026-12-22: several accounts on one server, each with private workspaces** (decision 18). Phase 6 is now two milestones (50 and 51), so remote MCP becomes 52–53 and mobile 54. Sharing a workspace between accounts stays out. Also decided: an admin adds each account directly, with no invite or sign-up flow (19), and the server is on public HTTPS and usable from the local network (2).

## Goal

1. Run jota on a machine you control (home server, VPS, NAS) and use it from any browser: laptop, phone, work machine.
2. **Retire Electron.** The same server is also the desktop app: installed locally, running at login, opened in a browser window, fully usable offline. Alerts go through a Telegram or Zalo bot instead of the tray (Phases 1, 2, 3).
3. Let remote AI assistants (ChatGPT, Claude.ai / Claude mobile, and anything else that speaks **remote MCP**) read and write the vault, with the same git-backed undo net the local MCP server has today.
4. Make jota the shared, long-term **memory** of those assistants: they recall who you are, what you're working on and what was decided, and save new facts back, all as markdown you can read, edit and undo (Phase 4).
5. Make the Dashboard the daily screen for work and life, with assistants planning the day, sorting captured items and reporting what they changed (Phase 5).
6. Keep everything that makes jota jota: markdown is the only source of truth, the SQLite index is a rebuildable cache, every write is a git commit tagged by origin, business logic lives in `services/*.ts`.
7. Let a few people (a household, a small team) each have their own private jota on one server (Phase 6).

Non-goals (v1): sharing a workspace between accounts, public sign-up, a hosted SaaS, a tray icon or native OS notifications (alerts go through the bot, plus in-app notifications while a jota window is open), offline writes from a phone.

## Where the code stands today (what makes this easier or harder)

Easier than it sounds:

- The server already runs headless: `server/src/index.ts` has `startServer`, serves the built client when `CLIENT_DIST_DIR` is set, and falls back to `index.html` for client routes. Electron just spawns it.
- The client already works without Electron: `client/src/lib/jotaBridge.ts` returns `null` outside it, and the folder picker, attachment opening, launch-at-login, and desktop-entry UI all degrade on that.
- MCP tools are already transport-independent: `registerTools(server, defaultWorkspace)` in `server/src/mcp/tools.ts` takes any `McpServer`. Only `mcp/index.ts` knows about stdio.
- Auto sync already runs in the server process (`startAutoSyncScheduler`), not Electron.
- Service writes are synchronous (`fs.*Sync`, sync git). Inside one Node process, two requests can't interleave mid read-modify-write. In server mode, REST and MCP share one process, so the file race from milestone 22 can't happen there (stale edit forms still can, see Phase 7).

Harder:

- **No authentication at all.** `app.use(cors())` with no options allows every origin. That's acceptable only because the server binds to `127.0.0.1`. Exposing it as-is would hand the vault to anyone who reaches the port.
- **Pre-existing local hole:** the wildcard CORS also means any website open in the user's browser can `fetch('http://127.0.0.1:<port>/api/...')` and read or write the vault today. The packaged app's random port makes this harder, not impossible (ports are scannable). Worth fixing regardless of this proposal (Phase 0).
- **One global "active workspace"** in `~/.jota/config.json`, read by every route through `getActiveWorkspaceOrThrow()`. With a phone and a laptop open at once, switching the workspace on one switches it on the other.
- **Reminders live in Electron.** The daily journal reminder and `@remind(...)` task reminders are computed and shown by `electron/src/reminder.ts`, on purpose (PLAN.md: the server never decides local time). A headless server has no notification center and needs a time zone (Phase 2 moves them into the server and sends them through a bot).
- **Absolute paths everywhere.** The web UI can register any folder path (`POST /api/workspaces {path}`). On a server that must be confined to a data directory.
- **The UI is desktop-sized.** No responsive/mobile layout, no PWA manifest.
- **Uploads are unbounded.** `multer({ storage: memoryStorage() })` has no size limit.
- **WebCrypto needs a secure context.** Encryption (milestone 31) uses WebCrypto in the renderer, which browsers only expose over HTTPS (or `localhost`). Plain-HTTP LAN access would break encrypt/decrypt.

## Shape of the solution

One codebase, no Electron, two run modes of the same server chosen by `JOTA_MODE` (default `local`):

| | `local` (desktop, replaces Electron; Phase 1) | `server` (Phase 6) |
|---|---|---|
| Launched by | the `jota` launcher; a user-level service at login | `node dist/index.js` / Docker |
| Bind | `127.0.0.1:4174`, fixed so the browser origin (and an installed PWA, `localStorage`) stays the same across launches | `JOTA_HOST` / `JOTA_PORT` (default `0.0.0.0:4174` in the container) |
| Accounts | none: one person, no login | one or more, each with private workspaces |
| Config dir | `~/.jota` (unchanged; `JOTA_HOME` overrides) | `JOTA_HOME` (e.g. `/data/config`), with a folder per user |
| Workspaces | any folder, chosen with an in-app folder browser | only under the user's folder in `JOTA_WORKSPACES_ROOT` (e.g. `/data/workspaces/<username>`) |
| Web UI auth | none by default: loopback only, plus Phase 0's Host/Origin checks; optional password | username and password + session cookie |
| OS integration | the server opens folders and attachments in the OS's default app | none (attachments download / open in a new tab) |
| MCP | stdio (`jota mcp`) | stdio **and** Streamable HTTP at `/mcp`, OAuth 2.1 + personal access tokens |
| Alerts | Telegram/Zalo bot; in-app notifications while a jota window is open | a Telegram/Zalo bot per user |
| Time zone | the OS's | per user, in Settings; `TZ` is the default |

The modes differ only in config, a few guarded routes (folder browser, open-in-OS) and whether requests carry a user, not in separate code paths.

Deployment shape for `server`: a Docker image (Node 22+ for `node:sqlite`, `git` installed, non-root user, one `/data` volume). Put it behind a TLS reverse proxy. A `docker-compose.yml` with Caddy (automatic HTTPS) is the reference setup.

**Reachability matters for ChatGPT.** ChatGPT and Claude.ai connect to remote MCP servers from their own clouds, so the `/mcp` endpoint needs a public HTTPS URL. A Tailscale-only setup works for the web UI and for local MCP clients (Claude Code, Codex CLI) but not for ChatGPT or Claude.ai. Options: a public domain behind Caddy, Cloudflare Tunnel, or Tailscale Funnel. Decided 2026-12-22: a public HTTPS address that also works from the local network (Phase 6.2). Auth (Phases 6 and 8) is mandatory before exposing anything.

## Phases / milestones

Each phase is shippable and verifiable on its own. Phases are numbered in the suggested order (see the end), and milestone numbers continue from 39 in the same order, except Phase 7, which is the existing milestone 22 pulled forward.

### Phase 0 — Lock down the existing local server (milestone 40)

**Done 2026-12-19**, see PLAN.md "Local server hardening — milestone 40" and [the milestone notes](../progress-notes/milestone-40.md).

Worth doing even if nothing else here happens.

- Replace `cors()` with no CORS headers at all. The client is same-origin in packaged mode and goes through Vite's proxy in dev, so it doesn't need them.
- Reject requests whose `Host` isn't `127.0.0.1:<port>` / `localhost:<port>` (DNS-rebinding guard), and whose `Origin`, when present, isn't the app's own.
- No per-launch API secret (an earlier draft had Electron hold one). Electron is going away, and any process running as your user can read the vault files directly anyway, so a secret on the API would protect little. The Host and Origin checks are what stop web pages, and they're the real hole.
- Upload size cap on `multer` (configurable, e.g. 50 MB default).

Verify: a page on another origin can't read `/api/workspaces` (checked from the Browser pane); the Electron app still works until Phase 3 removes it; `npm test -w server`.

### Phase 1 — Local mode: the server as the desktop app (milestone 41)

**Built 2026-12-19**, see PLAN.md "Local mode — milestone 41" and [the milestone notes](../progress-notes/milestone-41.md). Verified on Linux; macOS, Windows and a reboot test are still open.

Goal: everything the Electron app gives a desktop user today, with no Electron and no network: install once, it runs at login, one click opens it in its own window, and everything except bot alerts, weather and remote sync works offline.

**Distribution.** One download per OS containing a portable Node runtime (22.5+ for `node:sqlite`), the built `server/dist`, `client/dist` and a `jota` launcher. That's what the packaged Electron app already ships, minus Chromium: tens of MB instead of 100+. The server has only pure-JS dependencies, so nothing needs a native build per OS. Decided: portable Node, not a single-file executable. Git stays the system `git` and isn't bundled, Windows included. Without it, History/Undo are hidden, as today, and Settings links to Git for Windows.

**The launcher (`jota`).**

- `jota` / `jota open`: if a jota server already answers on the port (the `/api/health` response identifies jota, so another program on 4174 isn't mistaken for it), it opens the UI. Otherwise it starts the server in the background (logs in `JOTA_HOME/logs/`, a `run.json` lock with pid and port so there's only one instance), waits for health, then opens the UI.
- Opening: if a Chromium-based browser is installed, `--app=http://localhost:4174` gives a window with no tabs or address bar, close to today's app window. Otherwise it uses the default browser. Once the PWA is installed (below), the OS launcher icon opens it directly.
- `jota install` / `jota uninstall` (user-level, no admin): a login service that keeps the server running in the background, replacing the tray as what keeps alerts and auto-sync alive after the window closes. It's a systemd `--user` unit on Linux, a LaunchAgent on macOS and a logon task in Task Scheduler on Windows, each restarting on failure. It also adds an app-menu entry (`.desktop` file / Start-menu shortcut) that runs `jota open`, and removes the Electron app's login item and desktop entry if they're present. Settings → "Run at login" in local mode calls the same code, so the toggle Electron had stays.
- `jota stop`, `jota status`, `jota logs`.
- `jota mcp`: the stdio MCP server, replacing `npm run mcp -w server` in Claude Code / Claude Desktop configs. Once Phase 8 exists, it can forward to the running server's `/mcp` instead of opening the vault itself, which removes the cross-process write race (Phase 7).
- Port 4174 is fixed on purpose. A browser origin includes the port, so a random port per launch would lose the installed PWA and every `localStorage` preference (tabs, view modes) each time. If something else holds the port, `jota` says so and points to `JOTA_PORT`.

**In the app.**

- `JOTA_MODE`, `JOTA_HOME` and one `getJotaHome()` replace every `os.homedir()` default in `lib/workspaces.ts` / `services/workspaces.ts` (also needed by Phase 6).
- **Folder browser** instead of the native picker: `GET /api/fs/dirs?path=` lists subdirectories only (names, no file contents), starting at the home folder, with "New folder here". Local mode only. The typed-path field stays.
- **Open in the OS:** `POST /api/system/open` opens a workspace folder or an attachment with the OS's default app (`xdg-open` / `open` / `explorer`). The server and the user share the machine in local mode, so this works the same as Electron's `shell.openPath`. The path checks move over from `electron/src/main.ts` (`isSafePathSegment`, attachments-only). Local mode only.
- **PWA install:** a manifest and a shell-only service worker (moved here from Phase 9). `localhost` counts as a secure context, so over plain `http://localhost` the app can be installed in Chromium-based browsers and Firefox (own window, dock/taskbar icon, app-menu entry), and WebCrypto (encryption) and the Notification API work. If the server isn't running, the cached shell shows "jota isn't running, run `jota`" instead of a browser error.
- **Offline:** the vault, index and git are all local. Only bot alerts (queued, Phase 2), weather, remote sync and calendar feeds (5.5) need a network. Each must fail quietly offline; check them one by one as part of this phase.

Verify: on a machine with networking off and no Node installed: unpack, `jota install`, reboot, and confirm the server is up after login with no window open; open from the app menu; install as a PWA; create a workspace with the folder browser; tasks, journal, notes with attachments, encryption round-trip; open an attachment and the workspace folder in OS apps; `jota mcp` works from Claude Code; a port conflict gives a clear message; `jota uninstall` leaves nothing behind.

### Phase 2 — Alerts via a Telegram or Zalo bot (milestone 42)

**Decided:** alerts go through a chat bot in both modes. No Web Push, no native OS notifications, no tray.

**⚠ reverses a settled decision:** "the server never decides what local time it is." Once the server sends alerts, it has to:

- Local mode uses the OS's time zone, which is what Electron effectively did. Server mode has a `timeZone` preference (IANA name, default from `TZ`, editable in Settings, pre-filled from the browser's `Intl.DateTimeFormat().resolvedOptions().timeZone`). `@remind(YYYY-MM-DDTHH:MM)` and `reminderTime` keep their zone-less format on disk and are interpreted in that zone. The grammar doesn't change.

**Scheduling moves into the server.** The tick in `electron/src/reminder.ts` becomes `services/reminders.ts`, running once a minute in the server process. It covers the daily journal reminder (today's entry still empty at `reminderTime`), `@remind` task reminders, snooze, collapsing more than 3 due in one tick into a summary, and the auto-sync conflict alerts from `syncNotifier.ts`. The rules stay the same; only where they run and how they're delivered change. The notification strings in `electron/src/i18n.ts` move with them.

**Channels**, behind one small interface (send text plus optional actions; receive replies), two implementations:

- **Telegram:** Bot API `sendMessage` with inline-keyboard buttons (Snooze 10 min / Done / Open). Button presses arrive as callback queries over `getUpdates` long polling.
- **Zalo:** send-only. Zalo Bot Platform `sendMessage` with `parse_mode: "markdown"`, split above 2000 characters. Zalo bots have no buttons, so each alert carries a URL that opens the UI on that task (or today's journal), where an alert bar offers Snooze 10 min / Done. jota doesn't read Zalo replies.
- **Receiving:** Zalo long-polls only during pairing, to learn the chat id, then stops. Telegram has two modes, chosen in Settings → Alerts:
  - **Polling** (default): `getUpdates` long polling. Needs no public URL, so it works in local mode and behind NAT.
  - **Webhook** (option): offered only when `JOTA_PUBLIC_URL` is an HTTPS URL, so in practice server mode behind the reverse proxy. Turning it on calls `setWebhook` with `JOTA_PUBLIC_URL/bot/telegram` and a random `secret_token`. Telegram then POSTs each update there. The route skips the login check, rejects any request whose `X-Telegram-Bot-Api-Secret-Token` header doesn't match (compared in constant time), answers 2xx at once and handles the update afterwards. Turning it off calls `deleteWebhook` and polling resumes (Telegram refuses `getUpdates` while a webhook is set). Settings shows the result of `getWebhookInfo` (pending updates, last error) so a broken proxy is visible. Pairing works in either mode.
- **The alert bar** (both channels): opening an alert's link shows Snooze 10 min / Done for that reminder, through the same service the Telegram buttons call. Telegram's "Open" button uses the same link.
- **Pairing:** Settings → Alerts: pick Telegram or Zalo, paste the bot token, and the server shows a one-time code. Send that code to the bot from your own chat. The server sees it while polling, stores that chat id, and (for Zalo) stops polling. Telegram messages from any other chat are ignored. The token and chat id live in `JOTA_HOME`'s config, never in a workspace or git, and are redacted from logs (Zalo's token is part of the request URL).
- **Links in alerts:** "Open" points at `JOTA_PUBLIC_URL` in server mode. In local mode it points at `http://localhost:4174/...`, which only opens on that desktop.
- The same bot connection is what 5.3 uses later for capture (a message to the bot becomes an inbox task), so there's one bot setup, not two.

**Offline and duplicates:**

- **Offline:** a failed send goes to an outbox in `JOTA_HOME` and is retried with backoff. On reconnect, alerts that still matter go out as one summary ("While you were offline: …"). Ones that no longer matter (yesterday's journal reminder, a task already done) are dropped. While a jota window is open, the client also shows a browser notification (Notification API, works offline on `localhost`) for any alert the bot couldn't deliver, or for every alert when no bot is set up. Known limit: an offline laptop with no jota window open gets its alerts only when the network returns.
- **The server alone sends alerts when a laptop and a server share a vault** (decided). Otherwise both would fire every alert. Alerts are a per-install, per-workspace switch: on by default in server mode, and in local mode off by default for a workspace with sync configured, so the laptop shows in-app notifications only. A local-mode workspace that syncs only to a plain git remote or WebDAV, with no jota server, can switch alerts back on. Settings warns when sync is configured and alerts are on.

Verify, for Telegram and for Zalo: pairing works and an unpaired chat is ignored. A task reminder set from the phone arrives at the right local time with the server in UTC. Snooze and Done work from the Telegram buttons, in polling mode and in webhook mode, and from the alert bar a Zalo link opens. Switching Telegram between polling and webhook loses no button press, and a webhook request with a wrong secret header gets 403. Zalo stops polling after pairing. The daily journal reminder is skipped when today already has a body. With the network cut: the outbox fills, an in-app notification shows, and one summary is sent on reconnect. The token doesn't appear in logs. An auto-sync conflict raises an alert.

### Phase 3 — Retire Electron (milestone 43)

**Decided (2026-12-18).** This lands once Phases 0, 1 and 2 have replaced everything the Electron app does, so there's never a gap where reminders stop working:

| Electron does today | Replaced by | Phase |
|---|---|---|
| Starts and supervises the server | `jota` launcher + user-level login service | 1 |
| Window | Chromium `--app` window or installed PWA | 1 |
| Native folder picker | In-app folder browser | 1 |
| Launch at login, Linux desktop entry | `jota install`, Settings "Run at login" | 1 |
| Open workspace folder / attachment in OS apps | `POST /api/system/open` | 1 |
| Tray that keeps the app alive after the window closes | The login service | 1 |
| Native notifications, snooze action | Telegram/Zalo bot + in-app notifications | 2 |
| Sync-conflict notifications (`syncNotifier.ts`) | Same bot channel | 2 |
| Ctrl+W relay (and Ctrl+T, Ctrl+1–5, which browsers take) | Browser-safe shortcuts (pulled forward from Phase 9) | 3 |

Work:

- Delete the `electron/` workspace and its packaging scripts. Root `npm run dev` runs the server (`tsx watch`) and Vite together. `npm run package` builds the Phase 1 downloads.
- Client: remove `jotaBridge` and its callers. Settings loses "Launch at login" (now "Run at login", Phase 1) and "Add to applications menu" (now done by `jota install`).
- Keyboard shortcuts: pick browser-safe alternatives for tab open/close/switch.
- Migration: none for data. `~/.jota/config.json`, workspaces, per-workspace `reminderTime` and `lastReminderFiredDate` are read as they are. `jota install` cleans up the Electron app's login item and desktop entry.
- Docs: CLAUDE.md ("shipped as an Electron desktop app", the architecture map), PLAN.md ("Desktop shell (Electron)", "Daily reminder", "Task reminders", "Project scaffold"), and the install instructions are rewritten in the same change.

Verify: a fresh machine goes from download to a working, offline jota with alerts arriving in Telegram (and in Zalo) and no Electron anywhere; an existing Electron user's `~/.jota` and workspaces open unchanged; a repo-wide search for `electron` finds only history (progress notes, git); `npm test -w server`.

### Phase 4 — jota as the AI assistants' memory (milestone 44)

**Decided (2026-12-19), built as milestone 44.** A new `memory/` content type; a `#private` tag plus a per-install list of excluded projects; the approval inbox built now, with `JOTA_MCP_SCOPE` (read/propose/write) chosen per MCP config until Phase 8's tokens carry the scope. PLAN.md "Memory — milestone 44" is the current design; where this section differs, PLAN.md wins.

Goal: any connected assistant (ChatGPT, Claude, Claude Code, Codex) starts a conversation already knowing who you are, what you're working on and what was decided before, and saves new durable facts back. One memory, shared by every assistant, stored as markdown you can read, edit and undo. No AI model change is needed: this is data plus MCP tools, and works with any MCP-capable assistant.

**This phase doesn't depend on self-hosting.** Over the existing stdio MCP server it already works for Claude Code / Claude Desktop / Codex on this machine. Phases 6–8 are what let ChatGPT and the phone apps reach it. It can be built before, after or between the other phases.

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
- **Per-grant scope** (Phase 8), three levels instead of two:
  - `read`: `recall` and every read tool, no writes.
  - `propose` (borrowed from Vault MCP Connector's reviewable write proposals): `remember`/`update_memory`/`forget` write `status: pending` files (an update or forget becomes a pending memory that `supersedes` the original, or a pending deletion marker) instead of changing anything active. The Memory page gets an inbox with Approve / Edit / Reject; approving is one commit, rejecting deletes the pending file. In v1 this covers memory only; task/note/journal/project writes still need `write`. Extending proposals to every content type would need a pending-change store and is a separate decision.
  - `write`: everything, as today over stdio.
  The consent screen defaults to `propose` for hosted assistants, so nothing they write takes effect without a look from you, while they can still remember things.
- `remember` refuses obvious secrets (API-key/password/token patterns) with a message to the model.

#### Later, only if keyword search turns out not to be enough

FTS5 finds "Postgres" but not "database choice". At personal scale an assistant running two or three keyword queries usually closes the gap. If it doesn't: store embeddings in the SQLite index (still a derived, rebuildable cache, so no rule changes) and make `recall(query)` hybrid lexical + vector. That's the one place a second model would enter, and it's a separate decision. Prior art suggests it will be needed eventually: nearly every memory product searches by meaning, including Basic Memory, and one self-hosted Obsidian server does it with pgvector + Ollama. A local embedding model (Ollama, or an in-process one) keeps vault text off third-party APIs, which matters more here than accuracy at the margin.

Verify: `npm test -w server` (memory parser round-trip fixture, service CRUD + duplicate check + superseded and expired (`validUntil`) filtering, pending proposals excluded from `recall` until approved, briefing size cap, private-item exclusion across every MCP read tool and `search_everything`); then live: start a fresh Claude Code session against a scratch workspace, state a preference, confirm a `memory/*.md` file appears with `source` set and a `[mcp:…:remember]` commit; start a new session and confirm the first thing it does is `recall` and it uses the preference; edit the memory in the UI and confirm the next `recall` reflects it; mark a project private and confirm no MCP tool returns it; connect with a `propose`-scope token, have the assistant remember something, and confirm it waits in the Memory inbox and only reaches `recall` after Approve. After Phase 8, repeat with ChatGPT and Claude.ai connectors and confirm all three assistants see the same memory.

### Phase 5 — Daily dashboard with AI assistants (milestones 45–49)

Goal: jota becomes the screen you open every morning for work *and* life, with assistants doing the planning, sorting and summarizing around it. The settled rule still holds: **jota never runs an AI itself** (no in-app chat, no model config). Assistants connect over MCP and do the thinking, on request or on their own schedule (Claude scheduled tasks, Claude Code `/schedule`, ChatGPT scheduled tasks). jota supplies the tools that make them good at your day and the places on the Dashboard where their work shows up. Every card below also works with no assistant at all, just with less in it.

None of these five depends on self-hosting. All work over today's stdio MCP; Phases 6–8 add phones and hosted assistants. Order within the phase: 5.1 → 5.5, but each is independent.

#### 5.1 Morning brief card + brief tools (milestone 45)

- **Where the plan lives:** a `## Plan` section in today's journal entry. Plain markdown in the body, so it's hand-editable, portable and versioned like everything else; no new frontmatter field and no new file type. Tasks are referenced with the existing `[[t_xxxxxxxx]]` wikilinks (milestone 32), which already render as live task chips with status, so "today's focus" is just the first few links in the plan.
- **Tools:**
  - `get_today({date?})`: everything needed to plan a day in one call: overdue/due-today/doing tasks (with priority), today's calendar events (5.5), inbox count (5.3), recurring items due (5.4), yesterday's journal first lines and plan, and today's plan if one exists. Phase 4's `recall()` stays the memory briefing; `get_today` is the day briefing, and the server instructions tell the assistant to call both at the start of a planning conversation.
  - `set_daily_plan({date, markdown})`: replaces the content under `## Plan` in that day's entry (creating the entry or the heading if missing, leaving the rest of the body untouched). Lazy-creation rules for journal files apply. Refused if the section contains `jota-enc:` tokens it would drop, same rule as other MCP writes.
- **Dashboard card** at the top: today's plan rendered (live task chips, clickable), with an "Edit" link into the journal. Without a plan yet, it shows the deterministic part of `get_today` (overdue, due today, doing, events) and a short "ask your assistant to plan your day" hint with copyable prompt text for a scheduled task or custom instructions.
- **Docs:** copy-paste routine prompts for "morning brief" and "end-of-day wrap-up" (the latter drafts a journal entry from the day's finished tasks and agent activity, for you to edit).

Verify: unit tests for the `## Plan` section replace (absent heading, heading in the middle, other headings after it, encrypted token refusal); live: a Claude Code session calls `get_today` then `set_daily_plan`, the card shows the plan with live chips, completing a task from the card updates its chip, and the journal file reads naturally in a plain editor.

#### 5.2 Agent activity feed with undo (milestone 46)

- **Data already exists:** every write is a git commit whose message starts with `[origin]` (`[api]`, `[mcp:<tool>]`, after Phase 8 `[mcp:<client>:<tool>]`, `[reminder]`). Nothing shows it across the whole workspace today, only per-file History.
- `GET /api/vault/activity?since=&origin=&limit=` over `vaultGit.getHistory` (extended with `since`/origin filtering), returning parsed `{commit, time, origin, client, tool, action, target, files}`. No new storage; hidden if git isn't available.
- **Dashboard card:** "Today: ChatGPT made 3 changes, Claude 2", expandable to the list, each row linking to the changed item, showing its diff (existing `GET /api/vault/diff/:commit`) and an **Undo** button (existing `POST /api/vault/revert/:commit`, whose conflict handling already returns a 409 with "undo the later change(s) first"). A full Activity page with filters by assistant and date.
- Proposals waiting in Phase 4's Memory inbox appear here too, as "N waiting for review".

Verify: tests for message parsing (every origin format in use, including old ones) and filtering; live: make changes via the UI and two MCP clients, confirm the feed groups them correctly and Undo reverts one and refreshes the affected page.

#### 5.3 Inbox capture + AI sorting (milestone 47)

- **Storage: a reserved project, not a new content type.** Inbox items are ordinary tasks in `projects/inbox.md` (created on first use, slug `inbox` reserved). Same grammar, same files, nothing new to parse, and an unsorted capture is still a readable checkbox line. Capture is fast because only the text is required.
- **Capture sources:**
  - The quick-add (Cmd/Ctrl+T) and a new mobile-friendly capture screen default to Inbox when no project is chosen.
  - **The alerts bot (Phase 2)**: with Telegram, the same paired chat and connection (polling or webhook); each message to the bot becomes an inbox task, photos become attachments, and only the paired chat id is accepted. Zalo polls only during pairing (Phase 2), so Zalo capture needs its webhook, which requires server mode with a public HTTPS URL (Phase 6). Without one, Zalo stays alerts-only.
  - Assistants: "remind me to…" becomes `create_task` into `inbox` when the assistant can't tell the project.
  - Later, if wanted: email-in, a browser share target (PWA, Phase 9).
- **Sorting:** a new `move_task({taskId, toProject})` service (moving a task block between project files in one commit; today a task can't change project at all) plus the existing `update_task` for due/priority/tags, and `create_note` / `remember` for items that aren't tasks (then the inbox task is deleted in the same commit). An assistant asked to "sort my inbox" uses these. With Phase 4's `propose` scope, its sorting waits for approval; with `write`, it applies directly and shows up in the 5.2 feed with Undo.
- **Dashboard card:** inbox count with the items, plus one-click manual sort (project picker) for when you'd rather do it yourself.

Verify: tests for `move_task` (task with description/checklist/doing timer moves intact, ids preserved, index and journal links still resolve, one commit); live: send a message to the bot, see it appear in the inbox card within a poll interval, ask Claude Code to sort the inbox, confirm moves and the activity feed.

**⚠ needs a yes:** the reserved `inbox` slug is a new convention. The bot integration itself comes from Phase 2.

#### 5.4 Recurring tasks and habits (milestone 48)

- **⚠ needs a yes: a task-grammar change.** A new `@every(...)` token, placed after `@remind(...)` in the fixed write order, parser and serializer updated together with a round-trip fixture.
- **Rule syntax** (small, readable, hand-typable): `@every(day)`, `@every(weekday)`, `@every(week)`, `@every(2 weeks)`, `@every(mon,thu)`, `@every(month)`, `@every(month on 15)`, `@every(year)`; a `!` suffix means "counted from completion instead of from the due date" (`@every(3 days!)`, for "water plants 3 days after I last did"). Unknown rules read as no recurrence, lenient like `@priority`.
- **What completing one does:** in the same write and commit as the status change, the service inserts the next occurrence directly above the completed one: same text, tags, priority, checklist (unticked), description, a new id, `@created` now, `@due` the next date, and the same `@every`. The completed line keeps its `@done` and `@spent`, so history and time tracking per occurrence stay intact, and each occurrence is an ordinary task for every existing view. Same behavior whether done from the UI, Kanban drag, or MCP (one service implementation).
- **Habits:** a recurring task tagged `#habit` (no extra token). Streaks and a small done/missed strip are computed from the done occurrences in that project with the same text and rule. That match is a heuristic; if renames break streaks in practice, a `@series(...)` token is the fallback, as a separate decision.
- **Dashboard:** a Habits card for today's due `#habit` items with streaks; recurring tasks otherwise appear in the normal buckets.
- `create_task`/`update_task` take `every` (`null` clears), validated by one `normalizeEvery`.

Verify: round-trip fixture with every rule form; next-date tests across month ends, leap years, weekday rules and `!` rules; completion creates exactly one next occurrence, also via MCP; undoing the completion commit removes the occurrence it created.

#### 5.5 Calendar feed (read-only) (milestone 49)

- **Source:** one or more secret ICS URLs (Google Calendar's "secret address in iCal format", Outlook's published calendar, Fastmail, Nextcloud) per workspace, stored in the registry like weather/WebDAV settings. Read-only; jota never writes to your calendar.
- The server fetches each feed every 15 minutes, caches it at `.jota/cache/calendar/` (derived, deletable), and expands recurring events with an iCalendar library (to pick when building; must handle RRULE/EXDATE and time zones). Events are not vault content and never become markdown files.
- **Shown on:** the Dashboard's brief card (today's events in a timeline next to the plan), the Calendar page (events alongside due dates and journal marks), and `get_today` / a new `get_schedule({dateRange})` MCP tool, so assistants plan around real meetings.
- Times are shown in the browser's zone; "today" for the server-side tools uses the zone from decision 4.

Verify: tests against fixture `.ics` files (recurring event with an exception, all-day event, event in another zone, DST change); live: a real Google Calendar secret URL shows today's meetings on the Dashboard and in `get_today`.

### Phase 6 — Server mode with accounts (milestones 50–51)

Several people can use one server, each with their own login, workspaces, settings, bot, calendars and assistants. Nobody sees anyone else's data. There is no sharing between accounts. **Local mode doesn't change:** no accounts, no login, same `~/.jota` and same folders.

#### 6.1 User context (milestone 50)

> **Built 2026-12-22.** PLAN.md "User context — milestone 50" is the current design; this is the original proposal.

A refactor with no visible change in local mode. It comes first because every later part relies on it.

**A user is a config folder.** Everything that belongs to a person outside their vault (workspace registry, preferences, bot, calendar links, alert state) is already read from `getJotaHome()`. In server mode each account gets its own:

```
/data/config/                      JOTA_HOME
  users.json                       accounts (id, username, email, role, password hash, disabled)
  sessions.json, server.json       sessions (hashed), server-wide settings
  users/<userId>/config.json       that person's registry and preferences
  users/<userId>/alerts.json       that person's alert state
/data/workspaces/                  JOTA_WORKSPACES_ROOT
  <username>/<workspace>/          that person's vaults
```

Markdown, `.jota/`, git history and the task grammar stay exactly as they are: a workspace never records who owns it, so it can still be copied out and opened in local mode.

- **Carrying the user:** `runAsUser(userId, fn)` (Node's `AsyncLocalStorage`) wraps each request, MCP call and background job, and `getJotaHome()` resolves to that user's folder. This keeps service signatures and the ~60 registry reads unchanged.
- **It fails closed:** in server mode, reading a user's config outside a user context throws. It never falls back to a shared folder or a "first" user. Server-wide files have their own `getServerHome()`.
- **Workspace per request, not global** (decision 3, moved here from Phase 9). The client sends `X-Jota-Workspace: <id>`; where a header can't be sent (images, downloads) it goes in the URL. The id is looked up in that user's registry only, and an unknown one is a 404 whether or not it exists for someone else. `activeWorkspaceId` stays as "last opened": the default for a new device and for bot captures.
- **Background jobs run per user:** alert scheduler, bot receive loop, auto sync, calendar refresh. Each loops over enabled accounts inside `runAsUser`, and one account's failure never stops the others.
- **Module-level state** gets a user or workspace key: `commitClient` in `vaultGit.ts`, the `alertBot.ts` receive state, auto-sync listeners. Workspace ids must be unique across the server.

Verify: the whole existing suite passes with local mode unchanged; reading config without a user throws in server mode; two contexts interleaved over `await` keep their own registry, workspace and commit client; two browser windows stay on different workspaces at once; background jobs handle both users and survive one with a broken config.

#### 6.2 Accounts, login and isolation (milestone 51)

> **Built 2026-12-22, not yet tried on a real server.** PLAN.md "Accounts — milestone 51" is the current design; this is the original proposal.

- **Settings:** `JOTA_MODE=server`, `JOTA_WORKSPACES_ROOT`, `JOTA_HOST`, `JOTA_PORT`, `JOTA_PUBLIC_URL`, `TZ` (the default zone; each user can set their own). Login is required whenever the server binds to anything other than loopback.
- **First run:** creates the first admin. The page asks for a one-time setup code printed in the server log, so a stranger who finds the address first can't claim it. `JOTA_ADMIN_USER` + `JOTA_ADMIN_PASSWORD_HASH` skip the page.
- **Accounts:** two roles, `admin` and `user`. No sign-up, invites or emails. In Settings → Users an admin enters a **username and/or email** and a role; jota shows a random temporary password once, which the admin passes on. The person signs in with either name and must choose their own password before anything else opens. Resetting a forgotten password works the same way: a new temporary one. Temporary passwords expire after 7 days unused.
  - Username and email are each unique, compared case-insensitively. With only an email, the username is made from the part before the `@` (a number is added if it's taken). The username names the workspace folder, so it is limited to safe characters and never changes; the email can.
  - The email is only a sign-in name (and what `JOTA_AUTH=proxy` can match): jota doesn't send mail or verify it.
  - `jota users` on the host (list, add, reset, disable) covers a locked-out admin.
- **What an admin can do:** add, disable and delete accounts, reset passwords, see each account's disk use. The UI and API give an admin **no access to other people's content**. Whoever runs the machine can still read the files on disk, which the guide and Settings → Account say plainly; jota's encryption (milestone 31) is the answer for text that must stay private from them.
- **Disabling** ends sessions, tokens and background jobs at once. **Deleting** removes the account and its config but leaves the workspace folders unless the admin ticks a separate box. The last admin can't be disabled or deleted.
- **Login:** `node:crypto` scrypt hashes, an `HttpOnly; Secure; SameSite=Lax` cookie, sessions stored hashed. Every `/api/*` route except health, login and setup needs a session, and one with a temporary password can only change it, as one middleware ahead of all routers rather than per route. State-changing requests need a matching `Origin`. Attempts are limited per account and per address (the address comes from `X-Forwarded-For` only when the request is from the trusted proxy), and a wrong username or email answers the same as a wrong password. Settings gains "Change password" and "Sign out everywhere".
- **Optional `JOTA_AUTH=proxy`** (Authelia, Cloudflare Access, Tailscale headers): a trusted header from a trusted proxy address names the user by username or email. It must match an existing account; it never creates one.
- **Client:** login, setup and first-password pages; Settings → Account, and Settings → Users for admins; signing out or switching accounts clears cached queries and anything user-specific in `localStorage`. The service worker must never cache `/api`. Local-only sections are hidden based on `GET /api/system/info`.
- **Public HTTPS, also from the local network** (decision 2):
  - **One address everywhere.** `JOTA_PUBLIC_URL` (say `https://jota.example.com`) is used at home too. The router usually handles this by itself (NAT loopback); if not, a local DNS entry points the name at the server's LAN address, which also keeps jota working at home while the internet is down. The certificate is the same, so login, installed apps, saved settings and alert links work in both places.
  - **Optional second address** for networks that can't do that: `JOTA_EXTRA_URLS` (say `https://jota.lan`), which Caddy serves with its own certificate, trusted once per device. The Host and Origin checks accept exactly these addresses and no others. A device signs in separately at each.
  - **No plain `http://192.168.x.x`.** Browsers only allow encryption and app install over HTTPS, and passwords would cross the network readable. Caddy redirects HTTP to HTTPS, and only Caddy's ports are published; jota's own port isn't.
  - Being on the local network gives no extra trust: the same login applies. ChatGPT and Claude.ai use the public address.
- **Deployment:** `Dockerfile` (multi-stage, `node:22-slim` + `git`, non-root), `docker-compose.yml` with Caddy, `docs/self-hosting.md`, including domain and certificate setup, local DNS for LAN use, and how to bring in an existing local workspace.

**Isolation between accounts.** All accounts share one process and one OS user, so separation depends on jota's own checks. Some things that are harmless for one trusted person become ways into someone else's data. All of these are required before a second account can be created:

| Risk | Today | Needed |
|---|---|---|
| A workspace path outside the user's folder | any path is accepted | "New workspace" takes a name; the `realpath` must be inside `<root>/<username>` |
| A symlink inside a vault, for example one pulled from a git remote, pointing at another user's files | followed | server mode refuses symlinks when reading, writing, indexing and serving attachments; git runs with `core.symlinks=false` |
| A git remote that is a local path or a command (`/data/workspaces/an/…`, `ext::…`) | any URL is accepted | only `https://` and `ssh://`, checked when saved and enforced with `GIT_ALLOW_PROTOCOL` |
| Git using the server's own SSH key or saved credentials for everyone | shared | credentials per user; none inherited from the host |
| Calendar, WebDAV or git links aimed at the server's own network | fetched | private and loopback addresses refused after DNS lookup and on every redirect; an admin can allow specific hosts (a NAS, for example) |
| Two accounts pairing the same bot token | not possible with one user | refused: Telegram allows one reader per bot, and messages could reach the wrong person |
| One account filling the disk | upload cap only | optional quota per account |

- **Scale:** made for a household or a small team, not a public service. File and git work is synchronous, so one person's large sync briefly holds up everyone else. Moving git to async or a worker is a later step if it matters in practice.

Verify:
- **Isolation test over every route:** with accounts A and B, walk the list of registered routes; each must return 401 without a session, and with A's session and B's ids must return 404 and leave B's files unchanged. A new route missing from the test's list fails the suite.
- A test for each row of the table above; disabled accounts and expired temporary passwords are refused; a temporary password opens nothing but the change-password page; signing in works by username and by email; unknown Host and Origin values are refused, the listed ones accepted; an admin gets 404 for another person's content.
- Live: `docker compose up` on a scratch machine; set up an admin, add a second person, both work at once over HTTPS, one from the internet and one from the local network at the same address; files and commits land in the right folders; each gets only their own alerts; the encryption round-trip works.

### Phase 7 — Concurrent-write safety (pull milestone 22 forward)

> **Built 2026-12-22.** PLAN.md "Concurrent writes — milestone 22" is the current design; this is the original proposal. The app compares field by field instead of one version per item, and a stdio MCP server beside the app is now safe.

Milestone 22 was deferred because one person on one machine rarely races themself. Self-hosting changes that: the same person on two devices plus ChatGPT plus Claude can all write. (Accounts don't add to this: two people never write to the same workspace.) In-process interleaving can't happen (sync writes, one process), but these can:

- **Stale edit forms:** `TaskForm` resubmits every field, so an agent's change made while the form was open gets silently reverted. Fix with optimistic concurrency: each task/note/journal/project response carries a version (file mtime+size, or a content hash); `PATCH`/`PUT` sends `If-Match`; a mismatch is a `409` the UI turns into a "changed elsewhere — reload / overwrite" prompt. MCP updates use the same check with an optional `expectedVersion`, and the tool error tells the model to re-read.
- **Autosave overwrites** in the journal/note editor from another device: same version check, plus the existing "out-of-band vault change" poller refetching.
- A stdio MCP server running on the same host alongside server mode would reintroduce the cross-process race. Document "use `/mcp` in server mode".

This is still milestone 22's call. The proposal only argues it must land before Phase 8 ships write access to hosted assistants.

### Phase 8 — Remote MCP (milestones 52–53)

*(Built 2026-12-22, see PLAN.md "Remote agent access". Different from below: the assistant's name stays in the commit trailer, connections start with full `write`, and the OAuth part is hand-written. Checks with ChatGPT and Claude.ai on a real server are open.)*

**52: Streamable HTTP transport + personal access tokens.**

- Mount `/mcp` on the same Express app using the SDK's `StreamableHTTPServerTransport`. Reuse `registerTools` unchanged. Run it stateless (a fresh `McpServer` per request, or per session id) so restarts don't strand clients.
- **Every token belongs to one account.** `/mcp` runs each call inside that user's context (6.1), so `list_workspaces` and the `workspace` argument only ever see that person's workspaces. A session id from one token is refused with another. Disabling the account cuts its tokens off.
- stdio MCP on a server host needs an explicit `jota mcp --user <name>`; without it, it refuses to start.
- Default workspace for a remote client: a per-token setting ("this token targets workspace X", or "default = the first one"), replacing `JOTA_WORKSPACE`. The optional `workspace` argument from milestone 39 keeps working.
- **Personal access tokens** (Settings → "Agent access" → "Create token"): random 32-byte bearer tokens, stored hashed, shown once, with name, scope (`read`, `propose` or `write`; see Phase 4's proposals), last used, revoke. These cover clients that accept a static header: Claude Code (`claude mcp add --transport http jota https://…/mcp --header "Authorization: Bearer …"`), Codex CLI, Cursor, etc.
- Git origin gets the client name: `[mcp:<client>:<tool>]` (e.g. `[mcp:chatgpt:update_task]`), so History shows which agent made a change and per-agent undo stays easy.
- Add MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). ChatGPT and Claude use them to decide when to ask the user before a call; `delete_task` / `delete_note` get `destructiveHint: true`.
- A read-only token/client only sees read tools registered (not just refused at call time), so the assistant never plans around tools it can't use.

**53: OAuth 2.1 authorization server (for ChatGPT, Claude.ai, mobile apps).**

Hosted assistants don't take a pasted bearer token in their connector UI; they run the MCP authorization flow. jota becomes its own authorization server for its accounts:

- `/.well-known/oauth-protected-resource` (RFC 9728) on the MCP resource, and `401` with `WWW-Authenticate: Bearer resource_metadata=…` on unauthenticated `/mcp` calls.
- `/.well-known/oauth-authorization-server` (RFC 8414), `/oauth/authorize`, `/oauth/token`, `/oauth/register` (Dynamic Client Registration, RFC 7591), plus **Client ID Metadata Documents** (newer MCP spec; ChatGPT's docs list CIMD, DCR, and pre-registered clients). PKCE (S256) required. Audience/resource-bound access tokens. Short-lived access tokens + rotating refresh tokens. Redirect URIs must be HTTPS or loopback.
- `/oauth/authorize` reuses the Phase 6 login, then shows a consent page: which account is signed in, client name, redirect host, requested scope (read / propose / write), target workspace(s) from that account. Approving records a grant for that account; authorization codes and refresh tokens are bound to it.
- Settings → "Connected agents": the signed-in person's own grants and tokens, with scope, last used, and revoke. Registered OAuth clients are server-wide; grants never are.
- Implementation: start from the SDK's server-side auth helpers (`mcpAuthRouter`, `requireBearerAuth`, an `OAuthServerProvider` backed by a small JSON or SQLite store in `JOTA_HOME`, **not** the per-workspace index, since grants aren't vault content). Verify the helpers' current API before building; if they don't fit, it's a modest hand-written module.

Verify 52: Claude Code connects with a token over HTTPS; read tools work with a read token; writes are refused with a read token and show up in git as `[mcp:<name>:…]` with a write token; revoke cuts it off immediately; every tool called with A's token and B's workspace or item ids finds nothing. Verify 53: add jota as a custom connector in ChatGPT and in Claude.ai; complete the OAuth flow; list open tasks, create a task, see it in the web UI and in History; revoke the grant in Settings; confirm the next call fails and the assistant is prompted to reconnect.

### Phase 9 — Browser and mobile UX (milestone 54)

- Responsive layout pass: collapsible sidebar, single-column Dashboard/Kanban on narrow screens, touch targets, the CodeMirror editor on mobile keyboards. Check the `design/` canvas first, since it's the visual source of truth.
- PWA on phones: the manifest and service worker exist from Phase 1; this adds mobile icons and checks installing to the Android / iOS home screen. Still shell caching only, with no offline writes from a phone, since those would need a sync/merge story.
- **Per-device preferences:** the workspace per device is done in 6.1. Here, tabs and view modes move to per-device storage; the rest stays in the user's config.
- Attachments open in a new tab / download (already the no-bridge fallback); check PDFs and large images on mobile.
- Keyboard shortcuts that collide with browser shortcuts are handled in Phase 3; check them again on mobile keyboards here.

### Laptop plus server

With Electron gone, "the desktop app as a client of the server" is just a browser window pointed at the server. Two setups, both with nothing new to build:

- **Online only:** use the server's URL from the laptop like any other device.
- **Offline-capable laptop:** run local mode on the laptop with its own copy of the workspace, synced to the server's copy with the existing git-remote or WebDAV auto-sync. Edits made offline sync when the network returns, with the existing conflict handling, and conflict alerts go out through the bot. The server alone sends alerts; the laptop shows in-app notifications only (Phase 2, decision 14).

## Prior art (surveyed 2026-12)

What already exists for "AI assistant memory", by approach, and what this proposal takes from each. Comparison articles in this space are mostly written by vendors, and star counts/licences came from third-party listings, so treat specifics as approximate and check project pages before relying on them.

| Approach | Examples | How it works | Strength | Weakness for this use |
|---|---|---|---|---|
| Built into the assistant | ChatGPT memory, Claude memory | Provider extracts facts from chats, stores them, injects them into every new conversation | Reliable: no tool call needed | One silo per assistant; moving it is a manual export/paste (Claude's import is labelled experimental) |
| Memory engines for developers | Mem0 / OpenMemory MCP, Zep / Graphiti, Letta, Supermemory, Cognee | An LLM auto-extracts facts into a vector store or temporal knowledge graph; retrieval by meaning | Automatic capture, good recall by meaning, conflict handling (Mem0), time-aware facts (Zep) | Built for apps serving many users; storage isn't human-editable; no undo history |
| Markdown + MCP | **Basic Memory**; Obsidian MCP servers (several remote/self-hosted with OAuth or API key; one pgvector + Ollama; Vault MCP Connector) | Markdown files as the source of truth, an index alongside, wikilinks, MCP tools for read/write/search | Human-readable and editable, portable, works across assistants | Facts or notes only, no tasks/journal; most are early community projects |
| API-level file memory | Anthropic's API memory tool (per Anthropic's docs; not re-checked in this survey) | The model reads/writes files in a `/memories` directory whose storage the developer implements | Same files-as-memory idea | For developers building apps, not for an end user's assistants |

**Closest match: Basic Memory** (open source, AGPL): markdown files the user and AI both edit, a SQLite index, wikilinks, search by meaning, opens in Obsidian, works with Claude/ChatGPT/Codex/Cursor, with a hosted option. That's very close to Phase 4's storage model. If the only goal were "assistants remember facts", Basic Memory already does it.

**What jota adds that none of the surveyed products combine:** memory *plus* the live state of your work (projects, tasks with status/priority/due dates, journal), *plus* git history with every write tagged by which assistant made it and one-click undo. An assistant that knows both what you told it and what you're actually doing today is the case for building this rather than adopting Basic Memory.

**Borrowed into this proposal:**

- **Reviewable write proposals** (Vault MCP Connector) → the `propose` scope and the Memory inbox (Phase 4, Privacy).
- **Time-aware facts** (Zep/Graphiti) → `validUntil` (Phase 4, Storage).
- **Add/update/replace instead of append** (Mem0) → `remember` returns the closest existing memories and steers the assistant toward `update_memory` or `supersedes` (Phase 4, Tools).
- **Search by meaning, done locally** (Basic Memory; pgvector + Ollama Obsidian server) → the "Later" step in Phase 4 is likely real; prefer a local embedding model.
- **Both API keys and OAuth** (remote Obsidian servers, because some ChatGPT clients can't open a browser for OAuth) → Phase 8 keeps personal access tokens alongside OAuth.
- **Push beats pull** (built-in assistant memory is reliable because it's injected automatically; every MCP-based memory has to be asked for) → Phase 4's server instructions, tool descriptions and user-side "call `recall` first" text.

Sources: [Basic Memory README](https://raw.githubusercontent.com/basicmachines-co/basic-memory/main/README.md), [Basic Memory on PyPI](https://pypi.org/project/basic-memory/), [Atlan: agent memory frameworks 2026](https://atlan.com/know/best-ai-agent-memory-frameworks-2026/), [Atlan: Mem0 alternatives](https://atlan.com/know/mem0-alternatives/), [Mem0 vs Letta vs Zep (DEV)](https://dev.to/plur9/mem0-vs-letta-vs-zep-which-should-you-use-for-agent-memory-1n8m), [Cognee: open-source AI memory tools](https://www.cognee.ai/blog/guides/best-open-source-ai-memory-tools-for-llm-agents-and-developers), [Claude: importing and exporting memory](https://support.claude.com/en/articles/12123587-importing-and-exporting-your-memory-from-chatgpt-and-other-ai-providers), [Remote MCP Server for Obsidian](https://forum.obsidian.md/t/remote-mcp-server-for-obsidian/117941), [Vault MCP Connector](https://community.obsidian.md/plugins/vault-mcp-connector), [Obsidian MCP with pgvector + Ollama](https://glama.ai/mcp/servers/f58d6sckf4).

## Security checklist (applies across phases)

- HTTPS only outside `localhost`; `Secure` cookies; HSTS at the proxy.
- No CORS headers on `/api`; CORS on `/mcp` and `/.well-known/*` only as the MCP spec requires.
- *(Built 2026-12-22, for the app's pages in both modes.)* Security headers (CSP aligned with markdown preview's `html: false`, `X-Content-Type-Options`, `frame-ancestors 'none'`). Serve attachments with `Content-Disposition: attachment` for anything not an image/PDF, so an uploaded `.html` can't run script on jota's origin.
- Accounts are isolated as in 6.2's table; the every-route isolation test runs in the normal suite.
- Workspace paths confined to the user's folder (`realpath` check, symlinks refused); attachment path checks already exist, re-audit for server mode.
- Tokens and refresh tokens stored hashed; never logged; constant-time compare.
- Bot tokens, calendar links and the paired chat id live in the user's config folder, never in a workspace or its git history; request URLs are redacted in logs (Zalo puts the token in the path). Messages from unpaired chats are dropped. The Telegram webhook route has a separate path and secret per account, and is unauthenticated otherwise, like login, setup and health: it checks the secret header, is rate-limited, and exists only while webhook mode is on.
- Local mode binds to loopback only. The folder browser and open-in-OS routes exist only in local mode. Binding to anything else turns login on.
- Git history is the audit log of every write, now with the client name in the origin tag. Account actions (login, add, reset, disable) go to a server log without secrets *(built 2026-12-22, `jota users log`)*.
- Backups: `/data` volume snapshots, plus the existing git-remote/WebDAV providers pushing off-box. The planned `.jota/backups/*.zip` job (milestone 18 leftover) becomes more valuable here.
- Rate limits on login, `/oauth/token`, `/oauth/register` (DCR is open by design; cap registrations and expire unused clients).
- Private items (Phase 4) are filtered in the service layer used by MCP, not in each tool, so a new tool can't forget the check; a test runs every read tool against a private fixture.

## Decisions needed before PLAN.md changes

1. **Desktop app's role. Decided 2026-12-18: retire Electron.** Desktop use becomes local mode (Phase 1), and Electron is removed in Phase 3 once its replacements have landed. Reverses the settled "Electron desktop app, not a browser-opened web app" decision, so CLAUDE.md and PLAN.md change with Phase 3.
2. **Exposure. Decided 2026-12-22: public HTTPS, also usable from the local network** at the same address, with built-in login (6.2). Hosted assistants (ChatGPT, Claude.ai) need the public address. Not chosen: a private network only (Tailscale).
3. **Active workspace per device vs. one global.** *(Settled by decision 18: per request, in milestone 50. With several accounts a global one isn't possible.)*
4. **Server-side time zone for reminders** (reverses the "server never decides local time" rule). Recommendation: yes. *(Done in milestone 42 with a single zone; one per user from milestone 50.)*
5. **Hosted assistants' write access.** *(Partly decided 2026-12-19: the three scopes exist from milestone 44, set per local MCP config with `JOTA_MCP_SCOPE`, default `write`; decided 2026-12-22: the consent page and new tokens start at `write`.)* Three scopes: `read`, `propose` (memory writes wait in an inbox for your approval) and `write`. Recommendation: the consent screen defaults to `propose`; `write` is an explicit choice per grant.
6. **Pull milestone 22 (concurrent-write safety) ahead of remote write access.** Recommendation: yes.
7. **Memory storage (Phase 4):** *(Decided 2026-12-19: the new `memory/` content type.)* a new `memory/` content type, or notes with a `kind: memory` field. Recommendation: the new content type, so assistant-written facts don't clutter your notes and the recall briefing can load them cheaply. Adds a content type, so it needs a yes per CLAUDE.md.
8. **Private boundary (Phase 4):** *(Decided 2026-12-19: both — a `private` tag and excluded projects.)* a `private` tag, excluded projects/folders, or both. Recommendation: both, with the tag as the everyday tool.
9. **Memory before or after self-hosting.** Recommendation: before. It works today over stdio with Claude Code / Claude Desktop, so you can find out whether the recall habit actually sticks before investing in the server, and the tool design carries over to `/mcp` unchanged.
10. **Phase 5 storage and grammar:** *(Partly decided 2026-12-19: the `## Plan` journal section, built in milestone 45, and the reserved `inbox` project with Telegram capture, built in milestone 47. The `@every(...)` token was approved and built in milestone 48, with a `@series(...)` id for habits.)* the `## Plan` journal section (5.1), the reserved `inbox` project with capture through the Phase 2 bot (5.3), and the `@every(...)` task token with "next occurrence on completion" semantics and `#habit` streaks (5.4). Recommendation: yes to all three; 5.4 is the only on-disk grammar change.
11. **Phase 5 placement.** Recommendation: 5.1 and 5.2 right after Phase 4 (they make the memory and agent access visible and trustworthy), 5.3–5.5 after that, all before self-hosting, since each works over local stdio MCP.
12. **Alert channel. Decided 2026-12-18: a Telegram or Zalo bot** (Phase 2), with in-app notifications while a jota window is open. No Web Push, no ntfy, no native OS notifications.
13. **Local mode password. Decided 2026-12-18: none by default.** Loopback only, Host/Origin checks, optional password for shared machines.
14. **Alerts when a laptop and a server share a vault. Decided 2026-12-18: the server alone sends them.** Implemented as a per-install switch with defaults (Phase 2).
15. **Desktop download format. Decided 2026-12-18: portable Node runtime** + built files + `jota` launcher. No single-file executable, no bundled Git on Windows.
16. **Zalo. Decided 2026-12-18:** alerts carry a link to the UI instead of reply actions, and polling is used only to learn the chat id at pairing.
17. **Telegram receiving. Decided 2026-12-18:** long polling by default, webhook as an option in Settings when an HTTPS `JOTA_PUBLIC_URL` is set (Phase 2).
18. **Accounts. Decided 2026-12-22: several accounts on one server, each with private workspaces.** Considered and not chosen: one server process per person (almost no work, but every person added by hand), and workspaces shared between accounts (roles, assignees, per-person timers and new `#private` rules; a team app, not this one).
19. **How people get an account. Decided 2026-12-22: an admin adds them by username or email.** No invite, sign-up or email flow. Written into 6.2: jota gives the admin a one-time temporary password to pass on, which the person replaces at first sign-in, so the admin never knows the real one.
20. **Bots with several accounts.** Recommendation, written into 6.1: each person pairs their own bot, as today. One shared bot for the whole server would be easier to set up, but it needs its own pairing and routing; it can come later without undoing anything.
21. **Reaching private addresses** (WebDAV or git on a home NAS). Recommendation, written into 6.2: blocked by default, with a list of allowed hosts set by the admin.

## Suggested order

Phases run in number order, 0 → 9, with 5.1 → 5.5 inside Phase 5.

Phase 0 is independently worth doing now. Phases 1–3 retire Electron without a gap: local mode first, then bot alerts, then deletion. Phase 4 gives Claude Code / Claude Desktop a working memory on this machine, and Phase 5 turns the Dashboard into the daily loop around it (5.3's capture reuses Phase 2's bot). In Phase 6, the user context (50) comes before login (51), because isolation is much harder to add once people have data on the server. After it, the same app runs on a server you and a few others can reach from anywhere. After Phase 8 ChatGPT and Claude.ai can use it, memory included. Phase 9 makes it pleasant on a phone.

## Open questions to verify during implementation

- The MCP TypeScript SDK's server-side auth helpers: exact current API and whether they cover CIMD.
- ChatGPT's current requirements for custom MCP connectors (plan tier, developer-mode toggle, write-action support), which reportedly differ by plan and have changed recently.
- Which hosts pass the MCP server's `instructions` to the model (Claude Code does; ChatGPT, Claude.ai and the mobile apps to check), since Phase 4's "call `recall` first" depends on it or on user-side instructions.
- Whether ChatGPT's and Claude's scheduled tasks can call MCP connectors unattended (5.1's morning brief and end-of-day routines rely on that; Claude Code `/schedule` can).
- Zalo's webhook for 5.3 capture: its limits for file downloads, and whether polling can be stopped and the webhook set without losing the pairing.
- Whether the Linux login service needs `loginctl enable-linger` to start before a graphical login, or whether "starts when you log in" is enough (it matches Electron's behavior).
- Whether `AsyncLocalStorage` keeps the right user through every library callback used in a request (multer uploads, the WebDAV client, streams, the MCP transport); 6.1's tests should cover each.
- Whether `node:sqlite` connections need a limit once several people's workspaces are open at once.
- Whether "ChatGPT Dot" (from the original request) is a distinct product with its own integration path, or a ChatGPT surface that uses the same connectors. I couldn't find a product by that name. This plan assumes it uses ChatGPT's remote MCP connectors.
