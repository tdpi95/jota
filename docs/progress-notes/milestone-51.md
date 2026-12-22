# Milestone 51 — Accounts, login and isolation

Phase 6.2 of the [self-hosting proposal](../proposals/self-hosted.md). Design: PLAN.md "Accounts — milestone 51". Guide: [self-hosting.md](../self-hosting.md).

## Small design calls made while building

- **Links are checked when a workspace is first used and after each pull**, not on every read as the proposal had it. jota can't create one there, and git writes them as text. Someone with shell access could add one while the server runs, but they can already read everything.
- **An unknown workspace id is refused in `requestContext`**, for every route, including ones that don't use a workspace (preferences). Before, each service had to look.
- **A bot already used by another account is refused only after its token was checked**, so nobody can ask which bots are connected.
- **Over the disk limit, text still saves.** Losing typed text is worse than going a little over.
- **git's DNS lookup happens in jota**, and git is tied to the result (`http.curloptResolve`, ssh `HostName` with `HostKeyAlias`), so a name can't change between the check and the connection.
- **Password hashes use `:` instead of `$`**, which Docker Compose would expand.
- **A new account opens straight into "New workspace"**, since nothing works without one.

## Found along the way

- **Slugs from the URL became paths unchecked** (`..%2F..%2F`), and commit ids reached git as possible options (`--output=`). Harmless with one trusted user; fixed in both modes.
- **A failed autosave marked the text as saved.** The next refresh could then replace it with the old version. This predates the milestone, but an expired session makes it likely. Failed saves now stay unsaved in the journal and note editors.
- **The note editor could replace text being typed** when the note was reloaded; the journal already guarded against it.
- **An unknown commit id gave a 500**; now a 404.

## Verified (2026-12-22)

- `npm test -w server`, including `lib/isolation.test.ts`.
- Live with the Compose stack on this machine (Caddy's own certificate, `jota.localhost`): setup, adding a person, temporary password, workspace in their folder, admin kept out, git/calendar links to other containers refused, sign-in limit with faked `X-Forwarded-For`, `jota users reset`, a restart. `git ls-remote` over the pinned HTTPS connection; SSH reached GitHub with the account's own key.
- In a browser on localhost: setup, users, first password, signing in again mid-typing with the text kept and saved, Vietnamese, and local mode without any of it.
- **Not covered**: a real domain and certificate, a second device, local-network access, a real bot per account, `JOTA_AUTH=proxy` with a real proxy, encryption over HTTPS.

## Added later (2026-12-22): page policy and account log

Two leftovers from the proposal's security checklist. Design: PLAN.md "Accounts — milestone 51", last two paragraphs.

- The offline page's inline script moved to `offline.js`, as the policy allows none. The service worker's cache is now `jota-shell-v2`.
- Refused attempts are logged once per address per 15 minutes, or guessing would flood the log.
- Checked with the built app in the browser: every main page, the editor, note preview with a remote image, weather requests and the offline page work without a violation; an injected script, an inline handler and a request to another site are blocked.
