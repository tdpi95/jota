# Proposal: self-hosted jota (web UI from anywhere + remote AI assistants)

> **Status: draft, not adopted.** Nothing here is in [PLAN.md](../../PLAN.md) yet. Several points below reverse or extend settled decisions (marked **⚠ reverses a settled decision**) and need an explicit yes before they go in. Once agreed, the adopted parts move into PLAN.md as milestones 40+ and this file is deleted or kept as history.

## Goal

1. Run jota on a machine you control (home server, VPS, NAS) and use it from any browser — laptop, phone, work machine — with no Electron install needed.
2. Let remote AI assistants (ChatGPT, Claude.ai / Claude mobile, and anything else that speaks **remote MCP**) read and write the vault, with the same git-backed undo net the local MCP server has today.
3. Keep everything that makes jota jota: markdown is the only source of truth, the SQLite index is a rebuildable cache, every write is a git commit tagged by origin, business logic lives in `services/*.ts`.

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
- **Personal access tokens** (Settings → "Agent access" → "Create token"): random 32-byte bearer tokens, stored hashed, shown once, with name, scope (`read` or `read+write`), last used, revoke. These cover clients that accept a static header: Claude Code (`claude mcp add --transport http jota https://…/mcp --header "Authorization: Bearer …"`), Codex CLI, Cursor, etc.
- Git origin gets the client name: `[mcp:<client>:<tool>]` (e.g. `[mcp:chatgpt:update_task]`), so History shows which agent made a change and per-agent undo stays easy.
- Add MCP tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). ChatGPT and Claude use them to decide when to ask the user before a call; `delete_task` / `delete_note` get `destructiveHint: true`.
- A read-only token/client only sees read tools registered (not just refused at call time), so the assistant never plans around tools it can't use.

**43: OAuth 2.1 authorization server (for ChatGPT, Claude.ai, mobile apps).**

Hosted assistants don't take a pasted bearer token in their connector UI; they run the MCP authorization flow. jota becomes its own (single-user) authorization server:

- `/.well-known/oauth-protected-resource` (RFC 9728) on the MCP resource, and `401` with `WWW-Authenticate: Bearer resource_metadata=…` on unauthenticated `/mcp` calls.
- `/.well-known/oauth-authorization-server` (RFC 8414), `/oauth/authorize`, `/oauth/token`, `/oauth/register` (Dynamic Client Registration, RFC 7591), plus **Client ID Metadata Documents** (newer MCP spec; ChatGPT's docs list CIMD, DCR, and pre-registered clients). PKCE (S256) required. Audience/resource-bound access tokens. Short-lived access tokens + rotating refresh tokens. Redirect URIs must be HTTPS or loopback.
- `/oauth/authorize` reuses the Phase 1 login, then shows a consent page: client name, redirect host, requested scope (read / read+write), target workspace(s). Approving records a grant.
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

### Phase 6 (optional) — Desktop app as a client of the server (milestone 46)

The Electron app gains "Connect to a jota server…": the window points at the remote URL instead of the embedded server, and the tray/notification code consumes the server's reminder service over HTTP. One vault, every device, the desktop app just a nicer window. Alternatively keep the desktop vault separate and sync it to the server's workspace with the existing git-remote or WebDAV provider. See decision 1.

## Security checklist (applies across phases)

- HTTPS only outside `localhost`; `Secure` cookies; HSTS at the proxy.
- No CORS headers on `/api`; CORS on `/mcp` and `/.well-known/*` only as the MCP spec requires.
- Security headers (CSP aligned with markdown preview's `html: false`, `X-Content-Type-Options`, `frame-ancestors 'none'`). Serve attachments with `Content-Disposition: attachment` for anything not an image/PDF, so an uploaded `.html` can't run script on jota's origin.
- Workspace paths confined to the root (`realpath` check); attachment path checks already exist, re-audit for server mode.
- Tokens and refresh tokens stored hashed; never logged; constant-time compare.
- Git history is the audit log of every write, now with the client name in the origin tag.
- Backups: `/data` volume snapshots, plus the existing git-remote/WebDAV providers pushing off-box. The planned `.jota/backups/*.zip` job (milestone 18 leftover) becomes more valuable here.
- Rate limits on login, `/oauth/token`, `/oauth/register` (DCR is open by design; cap registrations and expire unused clients).

## Decisions needed before PLAN.md changes

1. **Desktop app's role.** (a) Keep it standalone and local; the server is a separate deployment, synced via git/WebDAV if wanted. (b) Phase 6: the desktop app becomes a client of your server. Recommendation: (a) for now, (b) later. Phases 0–5 work either way.
2. **Exposure.** Public HTTPS (needed for ChatGPT / Claude.ai connectors) vs. private network only (Tailscale; web UI + local MCP clients only). Recommendation: public HTTPS with built-in auth, so hosted assistants work. That's the stated goal.
3. **Active workspace per device vs. one global.** Recommendation: per device (Phase 5). Global is acceptable in early phases if you mostly use one workspace.
4. **Server-side time zone for reminders** (reverses the "server never decides local time" rule). Recommendation: yes, single configured zone.
5. **Hosted assistants' write access.** Read-only by default with write opt-in per grant, or read+write by default. Recommendation: the consent screen defaults to read-only, with a checkbox to allow writes.
6. **Pull milestone 22 (concurrent-write safety) ahead of remote write access.** Recommendation: yes.

## Suggested order

0 → 1 → 3 (milestone 22) → 2 (42 then 43) → 4 → 5 → (6).

Phase 0 is independently worth doing now. After Phase 1 you have a usable private web app. After Phase 2 ChatGPT and Claude can use it. Phases 4–5 make it pleasant on a phone.

## Open questions to verify during implementation

- The MCP TypeScript SDK's server-side auth helpers: exact current API and whether they cover CIMD.
- ChatGPT's current requirements for custom MCP connectors (plan tier, developer-mode toggle, write-action support), which reportedly differ by plan and have changed recently.
- Whether "ChatGPT Dot" (from the original request) is a distinct product with its own integration path, or a ChatGPT surface that uses the same connectors. I couldn't find a product by that name. This plan assumes it uses ChatGPT's remote MCP connectors.
