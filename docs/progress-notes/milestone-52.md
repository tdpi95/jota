# Milestones 52 and 53 — Remote access for assistants

Phase 8 of the [self-hosting proposal](../proposals/self-hosted.md). Design: PLAN.md "Remote agent access — milestones 52 and 53".

## Requirements checked first (2026-12-22)

From the MCP authorization spec (2025-11-25), OpenAI's Apps SDK auth page and Claude's connector auth page:

- **ChatGPT** wants `S256` listed, the `resource` value echoed, and `iss` in every answer for its stable return address. It registers once and keeps the client id, so approved clients must not expire while in use.
- **Claude** needs a real 401 with `resource_metadata`, `resource` exactly equal to the typed address, and `none` among the token endpoint methods to use its published client document. Claude Code returns to localhost on any port. Refused refreshes must say `invalid_grant`.
- **Claude.ai custom connectors** can also send a fixed header, so a hand-made token works there too.

## Small design calls made while building

- **Server mode only.** A local jota has no accounts to bind a token to.
- **Limited to one workspace unless ticked.** A connector is easier to widen than to take back.
- **A refresh for a blocked account doesn't use up the token**, so a password reset doesn't disconnect every assistant.
- **Reusing a refresh token is allowed for 2 minutes**: the answer may have been lost, or two of the assistant's servers refreshed at once.
- **No CORS headers**: hosted assistants call from their servers. A browser-based client can't connect.
- **A bad request shows a page with a Cancel button** and never redirects by itself. Registration is open, so automatic redirects could send people anywhere.
- **Custom address schemes** (`cursor://`) are refused as return addresses, as planned. Those apps can use a token.

## Verified (2026-12-22)

- `npm test -w server`; `mcp/remote.test.ts` uses the SDK's own client and OAuth flow.
- The real `claude mcp add` + `claude mcp list` with a throwaway config: connected with a token, refused with 401 after revoking. The real `codex mcp list` reads the config jota shows (it doesn't connect).
- In the browser, on a scratch server: signed out → login → consent → back to a stand-in client using Claude Code's real published document → 32 tools, a task created, "Claude Code made 1 change" on the Dashboard. A read-only request offers only read. An unregistered return address is refused. English and Vietnamese consent pages.
- `jota mcp` in server mode refuses without `--user` and works with it.
- **Not covered**: ChatGPT, Claude.ai, HTTPS through Caddy, a real assistant conversation, the Cancel button in the browser, the Vietnamese Settings texts on screen.
