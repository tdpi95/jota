#!/usr/bin/env node
// The `jota` launcher (milestone 41, PLAN.md "Local mode"). One entry point
// for the desktop app:
//
//   jota [open]     start the server in the background if needed, open the UI
//   jota serve      run the server in the foreground (what the login service runs)
//   jota stop       stop the running server
//   jota status     show whether it runs, where, and whether it starts at login
//   jota logs [-f]  print (or follow) the server log
//   jota install    start at login + app-menu entry
//   jota uninstall  undo `install` and stop the server
//   jota mcp        the stdio MCP server, for Claude Code / Claude Desktop configs
//
// The port is fixed (4174, `JOTA_PORT` overrides) so the browser origin, and
// with it an installed PWA and `localStorage`, stays the same across starts.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { DEFAULT_PORT, getServerHome, getPort } from '../lib/jotaHome.js';
import { getHost } from '../lib/serverConfig.js';
import {
  appVersion,
  cliScriptPath,
  defaultClientDistDir,
  loginServiceUnavailableReason,
  readRunInfo,
  runFilePath,
  serverLogPath,
  type RunInfo,
} from '../lib/launcher.js';
import {
  installAppMenuEntry,
  installLoginService,
  isLoginServiceInstalled,
  removeAppMenuEntry,
  startLoginService,
  stopLoginService,
  uninstallLoginService,
} from '../lib/loginService.js';
import { openWithOs } from '../lib/osOpen.js';

/** Exit code for "the port belongs to another program": the login service is
 * told not to restart on it (RestartPreventExitStatus / no point retrying). */
export const EXIT_PORT_TAKEN = 2;
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;

type Probe = { kind: 'jota'; pid: number | null; version: string | null } | { kind: 'other' } | { kind: 'none' };

/** What answers on the port: a jota server, something else, or nothing.
 * Uses node:http, not fetch: fetch refuses the Fetch spec's "bad ports". */
export function probe(port: number): Promise<Probe> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { host: `127.0.0.1:${port}` }, timeout: 1500 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { app?: string; pid?: number; version?: string };
          if (body.app === 'jota') return resolve({ kind: 'jota', pid: body.pid ?? null, version: body.version ?? null });
        } catch {
          /* not JSON: not jota */
        }
        resolve({ kind: 'other' });
      });
    });
    // Refused: nothing listens. Anything else (a timeout, a non-HTTP reply):
    // something holds the port.
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (err: NodeJS.ErrnoException) => resolve(err.code === 'ECONNREFUSED' ? { kind: 'none' } : { kind: 'other' }));
  });
}

/** Ports every browser refuses to load (Fetch spec "bad port" list). */
const BROWSER_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117,
  119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636,
  989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function blockedPortMessage(port: number): string | null {
  return BROWSER_BLOCKED_PORTS.has(port) ? `Browsers refuse to open port ${port} (it's on their "unsafe port" list). Pick another JOTA_PORT.` : null;
}

function uiUrl(port: number): string {
  return `http://localhost:${port}`;
}

function portTakenMessage(port: number): string {
  return (
    `Port ${port} is in use by another program, so jota can't start there.\n` +
    `Stop that program, or run jota on another port with JOTA_PORT, e.g. JOTA_PORT=${port === DEFAULT_PORT ? 4175 : port + 1} jota\n` +
    `(a different port is a different browser origin: an installed app and per-browser settings start fresh there).`
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(port: number, want: 'jota' | 'none', timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probe(port)).kind === want) return true;
    await sleep(200);
  }
  return false;
}

// --- serve ------------------------------------------------------------------

/** Copies everything the process prints into JOTA_HOME/logs/server.log. */
function teeToLogFile(): string {
  const file = serverLogPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.statSync(file).size > LOG_ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no log yet */
  }
  const stream = fs.createWriteStream(file, { flags: 'a' });
  for (const target of [process.stdout, process.stderr]) {
    const original = target.write.bind(target) as (...args: unknown[]) => boolean;
    target.write = ((chunk: unknown, ...rest: unknown[]) => {
      stream.write(chunk as string);
      try {
        return original(chunk, ...rest);
      } catch {
        return true; // stdout closed (detached start): the file still gets it
      }
    }) as typeof target.write;
  }
  return file;
}

async function serve(): Promise<void> {
  const port = getPort();
  const blocked = blockedPortMessage(port);
  if (blocked) {
    console.error(blocked);
    process.exit(EXIT_PORT_TAKEN);
  }
  const existing = await probe(port);
  if (existing.kind === 'jota') {
    console.log(`jota is already running on ${uiUrl(port)} (pid ${existing.pid ?? '?'}).`);
    return;
  }
  if (existing.kind === 'other') {
    console.error(portTakenMessage(port));
    process.exit(EXIT_PORT_TAKEN);
  }

  if (!process.env.CLIENT_DIST_DIR) {
    const dist = defaultClientDistDir();
    if (dist) process.env.CLIENT_DIST_DIR = dist;
  }
  teeToLogFile();
  console.log(`[${new Date().toISOString()}] jota ${appVersion()} starting (pid ${process.pid}, JOTA_HOME ${getServerHome()})`);
  if (!process.env.CLIENT_DIST_DIR) console.warn('No built client found (client/dist): only the API will be served.');

  // Imported here so `jota mcp` / `jota status` don't load the whole server.
  const { startServer } = await import('../index.js');
  let server: Awaited<ReturnType<typeof startServer>>['server'];
  try {
    ({ server } = await startServer(port, getHost()));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      // Lost a race with another `jota serve`, or another program took it.
      if ((await probe(port)).kind === 'jota') {
        console.log(`jota is already running on ${uiUrl(port)}.`);
        process.exit(0);
      }
      console.error(portTakenMessage(port));
      process.exit(EXIT_PORT_TAKEN);
    }
    throw err;
  }

  const info: RunInfo = { pid: process.pid, port, startedAt: new Date().toISOString(), version: appVersion() };
  fs.writeFileSync(runFilePath(), JSON.stringify(info, null, 2) + '\n');
  console.log(`jota listening on ${uiUrl(port)}`);

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[${new Date().toISOString()}] ${signal}: stopping`);
    if (readRunInfo()?.pid === process.pid) fs.rmSync(runFilePath(), { force: true });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGHUP', () => shutdown('SIGHUP'));
}

// --- open -------------------------------------------------------------------

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** A Chromium-based browser that understands `--app=`, if one is installed. */
export function findAppModeBrowser(): string | null {
  if (process.platform === 'linux') {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable', 'brave-browser', 'vivaldi']) {
      const found = onPath(name);
      if (found) return found;
    }
    return null;
  }
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    for (const root of ['/Applications', path.join(process.env.HOME ?? '', 'Applications')]) {
      candidates.push(
        path.join(root, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
        path.join(root, 'Microsoft Edge.app', 'Contents', 'MacOS', 'Microsoft Edge'),
        path.join(root, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(root, 'Brave Browser.app', 'Contents', 'MacOS', 'Brave Browser'),
      );
    }
  } else if (process.platform === 'win32') {
    for (const root of [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']]) {
      if (!root) continue;
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      );
    }
  }
  return candidates.find((c) => fs.existsSync(c)) ?? null;
}

async function openUi(port: number): Promise<void> {
  const url = uiUrl(port);
  const browser = findAppModeBrowser();
  if (browser) {
    const child = spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore', windowsHide: false });
    const ok = await new Promise<boolean>((resolve) => {
      child.once('error', () => resolve(false));
      child.once('spawn', () => resolve(true));
    });
    child.unref();
    if (ok) return;
  }
  if (!(await openWithOs(url))) console.log(`Open ${url} in your browser.`);
}

/** Starts the server if nothing answers yet. Returns false if it couldn't. */
async function ensureRunning(port: number): Promise<boolean> {
  const state = await probe(port);
  if (state.kind === 'jota') return true;
  if (state.kind === 'other') {
    console.error(portTakenMessage(port));
    return false;
  }
  // Prefer the login service, so the service manager owns the process.
  if (loginServiceUnavailableReason() === null && isLoginServiceInstalled() && startLoginService()) {
    if (await waitFor(port, 'jota', 20_000)) return true;
  }
  const child = spawn(process.execPath, [...process.execArgv, cliScriptPath(), 'serve'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.unref();
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !exited) {
    if ((await probe(port)).kind === 'jota') return true;
    await sleep(200);
  }
  console.error(`jota didn't start. See the log: ${serverLogPath()}`);
  return false;
}

async function open(): Promise<number> {
  const port = getPort();
  const blocked = blockedPortMessage(port);
  if (blocked) {
    console.error(blocked);
    return 1;
  }
  if (!(await ensureRunning(port))) return 1;
  await openUi(port);
  return 0;
}

// --- stop / status / logs ---------------------------------------------------

async function stop(quiet = false): Promise<boolean> {
  const port = getPort();
  const state = await probe(port);
  if (state.kind !== 'jota') {
    const stale = readRunInfo();
    if (stale && stale.port === port) fs.rmSync(runFilePath(), { force: true });
    if (!quiet) console.log('jota is not running.');
    return true;
  }
  // A service-managed instance is stopped through its manager, so it isn't
  // restarted as a failure (Windows can only kill hard, which looks like one).
  if (isLoginServiceInstalled()) stopLoginService();
  if ((await probe(port)).kind === 'jota' && state.pid) {
    try {
      process.kill(state.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
  const stopped = await waitFor(port, 'none', 10_000);
  if (!quiet) console.log(stopped ? 'jota stopped.' : `jota didn't stop within 10 s (pid ${state.pid ?? '?'}).`);
  return stopped;
}

async function status(): Promise<number> {
  const port = getPort();
  const state = await probe(port);
  const reason = loginServiceUnavailableReason();
  const lines = [
    `jota ${appVersion()}`,
    state.kind === 'jota'
      ? `running: yes, ${uiUrl(port)} (pid ${state.pid ?? '?'}${state.version && state.version !== appVersion() ? `, version ${state.version}` : ''})`
      : state.kind === 'other'
        ? `running: no, port ${port} is held by another program`
        : `running: no (port ${port})`,
    `starts at login: ${reason ? `unavailable (${reason})` : isLoginServiceInstalled() ? 'yes' : 'no'}`,
    `JOTA_HOME: ${getServerHome()}`,
    `log: ${serverLogPath()}`,
  ];
  console.log(lines.join('\n'));
  return state.kind === 'jota' ? 0 : 3;
}

async function logs(follow: boolean): Promise<number> {
  const file = serverLogPath();
  if (!fs.existsSync(file)) {
    console.log(`No log yet (${file}).`);
    return 0;
  }
  const text = fs.readFileSync(file, 'utf8');
  process.stdout.write(text.split('\n').slice(-200).join('\n'));
  if (!follow) return 0;
  let offset = fs.statSync(file).size;
  for (;;) {
    await sleep(500);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      continue;
    }
    if (size < offset) offset = 0; // rotated
    if (size > offset) {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset);
      fs.closeSync(fd);
      process.stdout.write(buf);
      offset = size;
    }
  }
}

// --- install / uninstall ----------------------------------------------------

async function install(): Promise<number> {
  const reason = loginServiceUnavailableReason();
  if (reason) {
    console.error(`Can't install: ${reason}.`);
    return 1;
  }
  const port = getPort();
  const blocked = blockedPortMessage(port);
  if (blocked) {
    console.error(blocked);
    return 1;
  }
  const state = await probe(port);
  if (state.kind === 'other') {
    console.error(portTakenMessage(port));
    return 1;
  }
  // Hand a running instance over to the service manager.
  if (state.kind === 'jota') await stop(true);
  installLoginService(true);
  const notes = installAppMenuEntry();
  // A service manager started it; where there's none (XDG autostart only
  // runs at login), start it now the same way `jota open` would.
  const up = (await waitFor(port, 'jota', 10_000)) || (await ensureRunning(port));
  console.log(
    [
      'Installed:',
      '  - jota starts when you log in and keeps running after its window closes',
      '  - "Jota" in your app menu opens it',
      ...notes.map((n) => `  - ${n}`),
      up ? `jota is running on ${uiUrl(port)}.` : `The service was registered but jota isn't answering yet. See: jota logs`,
    ].join('\n'),
  );
  return up ? 0 : 1;
}

async function uninstall(): Promise<number> {
  uninstallLoginService(true);
  removeAppMenuEntry();
  await stop(true);
  for (const leftover of [runFilePath(), path.join(getServerHome(), 'logs')]) fs.rmSync(leftover, { recursive: true, force: true });
  console.log(
    `Removed the login service and the app-menu entry, and stopped jota.\n` +
      `Kept: your workspaces and ${path.join(getServerHome(), 'config.json')} (the workspace list and settings).`,
  );
  return 0;
}

// --- main -------------------------------------------------------------------

const HELP = `Usage: jota [command]

  open        Start jota if needed and open it (the default)
  serve       Run the server in the foreground
  stop        Stop the running server
  status      Show whether jota is running and starts at login
  logs [-f]   Print the server log (-f: keep following it)
  install     Start jota at login and add it to the app menu
  uninstall   Undo install and stop jota
  mcp         Run the MCP server on stdio (for Claude Code, Claude Desktop, ...);
              on a server, add --user <name>
  users ...   Manage accounts on a server (jota users help)
  version     Print the version

Environment: JOTA_PORT (default ${DEFAULT_PORT}), JOTA_HOME (default ~/.jota)`;

export async function main(argv: string[]): Promise<number> {
  const [command = 'open', ...rest] = argv;
  switch (command) {
    case 'open':
      return open();
    case 'serve':
      await serve();
      return -1; // keep running
    case 'stop':
      return (await stop()) ? 0 : 1;
    case 'status':
      return status();
    case 'logs':
      return logs(rest.includes('-f') || rest.includes('--follow'));
    case 'install':
      return install();
    case 'uninstall':
      return uninstall();
    case 'mcp':
      // stdout is the JSON-RPC channel from here on: print nothing to it.
      await import('../mcp/index.js');
      return -1;
    case 'users':
      return (await import('./users.js')).usersCommand(rest);
    case 'version':
    case '--version':
    case '-v':
      console.log(appVersion());
      return 0;
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`);
      return 64;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
