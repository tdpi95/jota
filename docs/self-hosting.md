# Self-hosting jota

Run jota on a home server, NAS or VPS and use it from any browser. Several
people can share one server: each has their own account and private
workspaces.

You need Docker with Compose, and a domain name such as `jota.example.com`
that points to the server. Ports 80 and 443 must be reachable from the
internet so the HTTPS certificate can be issued.

## Start

```bash
git clone https://github.com/tdpi95/jota.git && cd jota
echo "JOTA_DOMAIN=jota.example.com" > .env
docker compose up -d
docker compose logs jota
```

The log shows a one-time **setup code**. Open `https://jota.example.com`,
enter the code and create the first account, which is an admin. If you lose
the code, restart jota to get a new one.

## People

In **Settings → Users**, enter a username or an email. jota shows a temporary
password once: pass it on. It works for 7 days, and the person chooses their
own password when they first sign in. There is no public sign-up, and jota
sends no email.

- A forgotten password works the same way: **Reset password**.
- **Disable** signs someone out everywhere and stops their alerts and sync.
- **Delete** keeps the workspace files on the server unless you tick the box.
- An admin can't open other people's workspaces in jota. Whoever runs the
  machine can still read the files on disk, except text encrypted in jota.

The same from the command line, for example when you're locked out:

```bash
docker compose exec jota jota users list
docker compose exec jota jota users add an@example.com
docker compose exec jota jota users reset an
```

Sign-ins, failed attempts, password and account changes, and connected
assistants are logged with their time and address:

```bash
docker compose exec jota jota users log
```

## At home, on the same network

Use the same address. Many routers handle this on their own. If
`https://jota.example.com` doesn't open at home, add a local DNS entry in your
router (or Pi-hole, AdGuard Home) that points the name to the server's local
address. jota then also works at home when the internet is down.

If you can't change local DNS, add a second address:

1. Uncomment the `jota.lan` block in `deploy/Caddyfile`.
2. Add `JOTA_EXTRA_URLS=https://jota.lan` to `.env`, and make the name point to
   the server on each device.
3. Copy the certificate out, and trust it once on each device:

   ```bash
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .
   ```

4. Run `docker compose up -d --force-recreate`.

Plain `http://192.168.x.x` doesn't work on purpose: passwords would cross the
network readable, and browsers only allow encryption and app install over
HTTPS. Being on the local network doesn't skip signing in.

## Bringing in a workspace

Copy the folder into the person's own folder, named after their username,
then create a workspace **with the same name** in jota. It's opened as it is.

```bash
docker compose cp ~/Notes jota:/data/workspaces/an/Notes
docker compose exec -u root jota chown -R node:node /data/workspaces/an
```

A workspace that contains symbolic links is refused.

## Sync and calendars

- **Git** remotes must be `https://` or `ssh://` (`git@host:path` works). For
  SSH, each account has its own key, shown under Settings → Remote sync. For
  HTTPS, put a token for that one repository in the address; it's stored in
  the workspace's git settings.
- Links to the server's own network (a NAS, another container) are refused
  unless an admin lists the host in Settings → Users.
- Each person connects their own Telegram or Zalo bot.

## AI assistants

Each person connects their own, in **Settings → Agent access**, and can revoke
them there at any time. An assistant only reaches the account that connected it.

- **ChatGPT, Claude.ai**: add a custom connector with
  `https://jota.example.com/mcp`. You're sent to jota to sign in and choose what
  it may do. The server must be reachable from the internet.
- **Claude Code, Codex, Cursor**: make an access token in the same place and
  paste the config shown with it. Claude Code can also sign in: add the address
  without a token.
- **On the server itself**: `jota mcp --user an`.

New connections may read and write by default. "Propose memories" and "Read
only" are the narrower choices.

## Backups

Everything is in two Docker volumes. `workspaces` holds the markdown files and
their git history; `config` holds accounts, settings and keys.

```bash
docker compose exec -T jota tar -C /data -cz config workspaces > jota-backup.tar.gz
```

The backup contains password hashes and saved links, so keep it private.

## Updating

```bash
git pull && docker compose up -d --build
```

## Settings

| Variable | Meaning |
|---|---|
| `JOTA_MODE=server` | Accounts and login. Without it jota only listens on its own machine. |
| `JOTA_PUBLIC_URL` | The address people use. Must be `https://`. |
| `JOTA_EXTRA_URLS` | More `https://` addresses, separated by commas. |
| `JOTA_WORKSPACES_ROOT` | Folder for all workspaces, one subfolder per username. |
| `JOTA_HOME` | Folder for accounts and settings. |
| `JOTA_HOST`, `JOTA_PORT` | Where jota listens. Default `127.0.0.1:4174`. |
| `JOTA_TRUSTED_PROXY` | Which addresses are your reverse proxy. Default `loopback`; the Compose file uses `uniquelocal`. |
| `JOTA_ADMIN_USER`, `JOTA_ADMIN_PASSWORD_HASH` | Make the first admin without the setup page. Get the hash from `jota users hash`. |
| `JOTA_AUTH=proxy`, `JOTA_AUTH_HEADER` | See below. |
| `TZ` | Time zone until someone sets their own. |

### Your own login system

With Authelia, Authentik or similar in front of jota, set `JOTA_AUTH=proxy`
and `JOTA_ADMIN_USER`. jota then believes the username or email in the
`Remote-User` header (`JOTA_AUTH_HEADER` changes the name), but only from
`JOTA_TRUSTED_PROXY`. Each person still needs a jota account. Your proxy must
remove that header from incoming requests, and nothing else may be able to
reach jota's port from those addresses.

For AI assistants to connect, the proxy must let `/mcp`, `/.well-known/`,
`/oauth/token`, `/oauth/register` and `/oauth/revoke` through without its
login. They bring jota's own token instead.

### Without Docker

Node 22.5 or newer, git and `ssh-keygen` are needed. Build with
`npm ci && npm run build -w server && npm run build -w client`, set
`JOTA_MODE`, `JOTA_HOME`, `JOTA_WORKSPACES_ROOT`, `JOTA_PUBLIC_URL` and
`CLIENT_DIST_DIR=client/dist` (as an absolute path), and run
`node server/dist/index.js` behind a reverse proxy that passes the `Host`
header on.
