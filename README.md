# Jota

**Journal + Tasks, in plain markdown**

A local-first app for your daily tasks, journal, and notes. It runs on your
own computer (or a server you host) and opens in its own browser window.
Everything is saved as plain `.md` files in a folder you choose. There's no
account, no cloud backend, and no lock-in: you can read, edit, `grep`,
sync, or back up your vault with tools you already use.

Built in: kanban with automatic time tracking, a daily journaling reminder,
git-backed undo for every edit, optional git or WebDAV sync, passphrase
encryption for private journal entries and notes, and an MCP server so AI
agents like Claude can work with your tasks too.

**[⬇ Download the latest release](https://github.com/tdpi95/jota/releases/latest)**

## Screenshots

| Dashboard                                    | Project (Kanban)                                             |
| -------------------------------------------- | ------------------------------------------------------------ |
| ![Dashboard](docs/screenshots/dashboard.png) | ![Project kanban board](docs/screenshots/project-kanban.png) |

| Journal entry                                                                    | Calendar                                             |
| -------------------------------------------------------------------------------- | ---------------------------------------------------- |
| ![Journal entry with linked tasks and git history](docs/screenshots/journal.png) | ![Full-page calendar](docs/screenshots/calendar.png) |

| Notes                                                             | Dark theme                                                  |
| ----------------------------------------------------------------- | ----------------------------------------------------------- |
| ![Notes list with tag filtering](docs/screenshots/notes-list.png) | ![Dashboard in dark theme](docs/screenshots/dark-theme.png) |

## Download

Grab the download for your OS from the
[latest release](https://github.com/tdpi95/jota/releases/latest) (a
`.tar.gz` for Linux, a `.zip` for Windows) and unpack it anywhere. It
bundles its own Node runtime, so nothing else is needed. Then, once:

```bash
bin/jota install      # Windows: bin\jota.cmd install
```

jota now starts at login, keeps running after its window closes, and "Jota"
appears in your app menu. Open it from there (or run `bin/jota`); it opens in
a Chrome/Edge app window when one is installed, and Chrome, Edge and Firefox
can also install it as an app. On first launch, pick any folder to use as
your workspace (an empty one is fine). `bin/jota uninstall` undoes the
install and keeps your data.

Optional: install [git](https://git-scm.com/) to get per-edit undo history
and git-remote sync. Everything else, including WebDAV sync, works without
it.

### On your own server

To use jota from several devices, or share one server between several people
with private workspaces each, see [Self-hosting](docs/self-hosting.md).

## Why Jota

**One place for your day.** Open it, add a task or a line to today's
journal, close it — every day, for years. If today's entry is still blank,
a quiet reminder nudges you.

**Tasks without the ceremony.** No epics, no story points, no workflow to
configure: a checkbox, a due date, tags if you want them, and a "Doing"
column whose timer starts itself. Add it, work it, check it off.

**Files that outlive the app.** Everything is plain `.md` — `grep` it, edit
it in vim, sync it however you like, read it in ten years on software that
doesn't exist yet. The app is just a window onto a folder you own.

**Let an AI help, safely.** A built-in MCP server lets Claude Code, Claude
Desktop, or any MCP client add tasks, log entries, or summarize your week.
Every write is a git commit tagged with who made it, so an agent edit you
don't like is one click to undo.

## Jota vs Obsidian, Logseq, and friends

Obsidian, Logseq, Foam, SilverBullet, and org-mode are great general-purpose
knowledge tools — backlinks, graphs, outliners, plugin ecosystems. You _can_
turn one into a task tracker and daily journal, but you'll be choosing
plugins and templates before you've written anything down.

Jota goes the other way: tasks, a daily journal, and lightweight notes work
the moment you open it, with nothing to configure. Kanban, automatic time
tracking, an MCP server for AI agents, per-edit undo, and git or WebDAV sync
are built in, not assembled from plugins.

**Pick Jota if** you want a zero-setup daily driver for tasks and
journaling that an AI agent can safely read and write.

**Stick with Obsidian or Logseq if** you want a linked knowledge graph or a
deep plugin ecosystem. Your Jota workspace is still just markdown, so
nothing stops you from opening it in other tools too.

## Features

- **Markdown is the source of truth.** Every task and journal entry is a plain
  `.md` file on your disk. A `node:sqlite` index is a derived, always-rebuildable
  cache — never a place data lives that isn't also in the files. Delete it,
  reopen the app, get identical results.
- **Rich tasks**: description, creation time, tags, due date, sub-tasks
  (checklists), and automatic time-tracking — move a task to "doing" and the
  clock starts, no manual timer. Drag-and-drop between Todo/Doing/Done
  columns.
- **Projects** carry a description, tags, and a color (from a preset palette
  or any custom hex) shown as calendar marks and badges, and can be grouped
  (e.g. "Work" / "Personal") for filtering on the Dashboard.
- **Journal entries** can link to the tasks you worked on that day, with a
  searchable task picker, and have the same Edit/Preview toggle as notes.
- **Notes**: a lightweight third content type alongside tasks and journal
  entries — just markdown files with a title, tags, and created/updated
  timestamps (`<workspace>/notes/<slug>.md`), with an Edit/Preview toggle for
  rendered markdown and the same git history/undo as everything else.
- **Encryption**: encrypt a whole journal entry or note, or just a
  selected phrase inside one, with a passphrase that's never stored. The
  file keeps only ciphertext, yet stays plain markdown. See
  [Encryption](#encryption) below.
- **File attachments**: attach images and files to tasks, journal entries,
  and notes (inserted as a plain markdown link/image, rendered inline in
  Preview mode), plus a profile image per project.
- **Dashboard**: today/overdue/this-week task buckets across all projects,
  recent projects, quick-add, and a cross-type search popup (Ctrl/Cmd+K).
- **Search**: one search across task titles/descriptions, journal bodies,
  note bodies, and project names/descriptions, with tag and date-range
  narrowing.
- **Calendar**: a compact sidebar month grid (marks due dates and journal
  entries, click-through to any day) plus a full-page Calendar view listing
  task titles per day, with a due/journal toggle and a year overview for
  fast month-picking.
- **Theming**: light/dark theme and a choice of accent-color palettes
  (Default, Green, Blue, Violet), switchable instantly in Settings.
- **Keyboard shortcuts**: app-wide shortcuts (quick search, quick add) plus
  find/replace inside the journal and note editors.
- **Multiple workspaces**, Obsidian-style — point the app at any folder via
  the in-app folder browser, switch between registered workspaces anytime.
- **Git-backed history**: every workspace is its own git repo, auto-committed
  on every write, tagged by origin (`[api]` vs `[mcp:<tool>]`) — any unwanted
  change (yours or an AI agent's) is a one-click revert away, with a diff
  view.
- **Remote sync**: push/pull to a git remote, or sync directly to a WebDAV
  server (Nextcloud, ownCloud, etc.) with no git remote needed — pick one
  provider per workspace in Settings. Both surface conflicts (a file changed
  on both sides since the last sync) rather than silently overwriting either
  side. WebDAV sync works even on a machine with no git installed at all —
  only local undo history and the git-remote option need it.
- **MCP server** for agent access — 32 read/write tools over the same
  service layer the app itself uses (projects, tasks, journal entries and
  links, notes, memory, and a cross-type `search_everything`), so any
  MCP-capable agent (Claude Code, Claude Desktop, etc.) can manage and
  summarize your tasks, journal, and notes directly. Targets an explicit
  workspace via `JOTA_WORKSPACE`, independent of whatever workspace the app
  itself has open.
- **Shared memory for your AI assistants**: assistants call `recall` at the
  start of a conversation to get who you are, your preferences and
  decisions, today's tasks and recent journal days, and save what you tell
  them with `remember` — one small markdown file per fact in `memory/`,
  shown on the Memory page where you can edit or delete it. Tag anything
  `private` (or hide whole projects in Settings) to keep it from every
  assistant; give an assistant read-only or "propose" access so its memory
  changes wait for your approval.
- **Inbox**: jot something down with the quick-add (it goes to the Inbox by
  default), send it to your paired Telegram bot (text, photos and files), or
  tell your assistant; sort the Inbox later from the Dashboard's card, or ask
  your assistant to sort it.
- **Recurring tasks and habits**: set a task to repeat every day, every
  weekday, every 2 weeks, on Mon and Thu, on the 15th of the month, or some
  days after you last did it. Marking it done adds the next one. Tag it
  `habit` to see its streak on the Dashboard.
- **Your calendar, read-only**: paste a calendar's secret iCal link (Google
  Calendar, Outlook and others) in Settings, and its events show next to
  your plan and on the Calendar page, and your assistants can plan around
  them. jota never changes your calendar.
- **Plan your day with an assistant**: ask it to plan your day and it reads
  what's overdue, due and in progress with `get_today`, then saves the plan
  as a `## Plan` section at the top of today's journal with
  `set_daily_plan`. The Dashboard's "Today's plan" card shows it with live
  task chips you can tick off. Prompts for a morning brief and an
  end-of-day wrap-up are in [docs/assistant-routines.md](docs/assistant-routines.md).
- **Alerts**: a daily nudge if you haven't journaled yet, task reminders,
  and sync-conflict alerts, sent to a Telegram or Zalo bot you pair in
  Settings (Telegram gets Snooze and Done buttons), or shown as a browser
  notification in an open jota window. They keep coming with the window
  closed, because jota runs in the background.

## Encryption

Journal entries and notes can hold private text that's encrypted on disk.
You can encrypt the whole entry, or just a sentence or word inside it.

### Using it

- **Encrypt** encrypts the whole entry. To encrypt only part of it, select
  the text and click the **🔒 Encrypt** popup that appears above it.
- **Show** asks for your passphrase and reveals the encrypted text on
  screen. You can read and edit it like any other text, and it's saved
  encrypted again after every edit. Click **Hide** to lock it again.
- **Decrypt** removes the encryption for good and saves the entry as plain
  text. For part of an entry, select the encrypted text, or right-click
  it, and choose **🔓 Remove encryption**.

While hidden, encrypted text shows as a 🔒 **Encrypted** chip in both the
editor and the preview. Click a chip to unlock.

### The passphrase

- One passphrase per workspace. You set it the first time you encrypt
  something, typing it twice.
- It's **never stored**, on disk or in any keychain. Jota keeps it in
  memory only until you click Hide, stop using the app for 15 minutes,
  switch workspace, or quit. You'll enter it again each session.
- **There's no recovery.** If you forget it, the encrypted text is gone.

### How it's stored

Each encrypted piece is an inline code span in place of the text it hides,
so the file is still valid, hand-editable markdown:

```markdown
Met `jota-enc:v1:pbkdf2-sha256:600000:…` at the usual place today.
```

It uses AES-256-GCM with a key derived from your passphrase by
PBKDF2-SHA256 (600,000 iterations). A fresh random IV is used for every
piece. Encryption happens only in the app window. The server, the search
index and git only ever see ciphertext.

### Good to know

- **Titles, tags and dates stay readable.** Only the body text is
  encrypted, not the frontmatter.
- **Git history keeps what was already committed.** Text that was saved as
  plain text before you encrypted it remains in the workspace's history.
  Encrypt private text before it's saved: edits autosave on a delay, so
  text encrypted right away never reaches disk as plain text.
- **Search skips encrypted text.** The surrounding plain text is still
  found.
- **AI agents can't read it.** MCP tools see the tokens as-is. An agent
  edit that would drop or change one is rejected, so an agent can't
  accidentally destroy encrypted content.
- **Tasks and projects can't be encrypted**, only journal entries and
  notes.

### Decrypting without the app

`jota-decrypt.html` is a single web page that decrypts your files in any
modern browser, so your data stays readable even without Jota. There's
nothing to install. Download it from the
[latest release](https://github.com/tdpi95/jota/releases/latest), or take
[scripts/jota-decrypt.html](scripts/jota-decrypt.html) from this repo, and
keep a copy next to your backups.

1. Double-click it to open it in your browser. It works offline.
2. Enter your passphrase, then choose or drop your `.md` files, or paste
   text.
3. Click **Decrypt**. Each file is shown with its encrypted text restored,
   with **Copy** and **Save** buttons. Save downloads a
   `*.decrypted.md` copy and leaves your original file untouched.

Everything happens inside the page. It makes no network requests at all
(its Content-Security-Policy blocks them), so your files and passphrase
never leave your computer. Text it can't decrypt (a wrong passphrase, or a
piece encrypted with a different one) is left as-is and highlighted.

## Development requirements

- [Node.js](https://nodejs.org/) **≥ 22.5** (for the built-in `node:sqlite`
  module — no native module to compile)
- [git](https://git-scm.com/) — needed for the local undo/history feature and
  for git-remote sync (each workspace is a git repo; the app shells out to
  your local git install). Not required for WebDAV sync, which talks to the
  server directly over HTTP.

Check your Node version:

```bash
node --version
```

## Getting started (development)

```bash
git clone <this-repo-url>
cd jota
npm install
```

This is an [npm workspaces](https://docs.npmjs.com/cli/v10/using-npm/workspaces)
monorepo (`server/`, `client/`) — one `npm install` at the root
installs everything.

### Run the app

```bash
npm run dev
```

Runs the server (`tsx watch`, port 4174) and the Vite client (port 5173,
with `/api` proxied to the server) together. Open http://localhost:5173. If
an installed jota already holds port 4174, give dev its own port and config
folder:

```bash
JOTA_PORT=4180 JOTA_HOME=/tmp/jota-dev npm run dev
```

### Run the tests

```bash
npm test
```

Runs the server package's test suite (`node`'s built-in test runner via
`tsx`) — markdown round-trip parsing/serialization, services, MCP tools
(driven through a real `@modelcontextprotocol/sdk` client), workspace
registry, git-backed history/revert, sync, and more.

### Typecheck

```bash
npx tsc --noEmit -p server
npx tsc --noEmit -p client
```

### Run the MCP server standalone

```bash
npm run mcp -w server
# or, targeting a specific workspace explicitly:
JOTA_WORKSPACE=/path/to/workspace npx tsx server/src/mcp/index.ts
```

Exposes 20 tools (`create_project`, `create_task`, `update_task`,
`get_task_summary`, journal linking, notes CRUD, `search_everything`, etc.)
over stdio to any MCP host (Claude Code, Claude Desktop, ...). See
[PLAN.md](PLAN.md) for the full tool list and [PROGRESS.md](PROGRESS.md)'s
"Milestone 10 notes" for how workspace targeting works.

### Build the download

```bash
npm run package
```

Builds the server and client, then writes `release/local/jota-<version>-<os>-<arch>/`
plus an archive: a `bin/jota` launcher, a bundled Node runtime, the built
server and client, and the server's production dependencies (see
[Download](#download) for how it's used). `jota status`, `stop`,
`logs -f`, `uninstall` and `mcp` (the MCP server) cover the rest. Port 4174
by default (`JOTA_PORT`), config in `~/.jota` (`JOTA_HOME`). The bundled
Node is the one running the build; for another OS pass
`--target <os>-<arch> --node <that OS's node binary>` to
`scripts/build-local-dist.mjs`. CI
([.github/workflows/build.yml](.github/workflows/build.yml)) builds the
Linux and Windows downloads on their own runners and attaches them to a
GitHub Release on every `v*` tag. Only the Linux build has been tried so
far.

## Project structure

```
jota/
  server/     # Express + TypeScript backend, markdown core, SQLite index, MCP server
  client/     # Vite + React + TypeScript frontend (i18n: en/vi)
  scripts/    # the download builder, the standalone decryptor
```

## License

[GNU AGPLv3](LICENSE) — free to use, fork, modify, and even sell or host
commercially, with one condition: if you run a modified version and let
others interact with it over a network (e.g. as a hosted service), you must
offer them the corresponding source code. Closes the "SaaS loophole" that
plain GPL leaves open, so improvements — commercial or not — stay available
to everyone rather than disappearing into a closed-source fork.
