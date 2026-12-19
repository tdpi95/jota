// Where the local-mode pieces live on disk (milestone 41, PLAN.md "Local
// mode"): the `jota` CLI script, the built client, the run lock and logs.
//
// Resolved from this module's own location, so the same code works from the
// repo (`server/dist/lib/launcher.js`) and from the portable download
// (`app/server/dist/lib/launcher.js`), which keep the same relative layout:
// `<root>/server/dist/...` next to `<root>/client/dist`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getJotaHome } from './jotaHome.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** True when running compiled JS (`dist/`), false under tsx from `src/`. */
export const isCompiledBuild = import.meta.url.endsWith('.js');

/** `server/dist/cli/jota.js` (or `src/cli/jota.ts` in dev). */
export function cliScriptPath(): string {
  return path.resolve(here, '..', 'cli', isCompiledBuild ? 'jota.js' : 'jota.ts');
}

/** The built client next to the server, if there is one. */
export function defaultClientDistDir(): string | null {
  const dir = path.resolve(here, '..', '..', '..', 'client', 'dist');
  return fs.existsSync(path.join(dir, 'index.html')) ? dir : null;
}

/** The app icon shipped with the built client (used by app-menu entries). */
export function appIconPath(): string | null {
  const dist = defaultClientDistDir();
  const icon = dist ? path.join(dist, 'icons', 'icon-512.png') : null;
  return icon && fs.existsSync(icon) ? icon : null;
}

let cachedVersion: string | null = null;
/** server/package.json's version (same as the root package's). */
export function appVersion(): string {
  if (cachedVersion === null) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(here, '..', '..', 'package.json'), 'utf8')) as { version?: string };
      cachedVersion = pkg.version ?? '0.0.0';
    } catch {
      cachedVersion = '0.0.0';
    }
  }
  return cachedVersion;
}

export interface Invocation {
  command: string;
  args: string[];
}

/**
 * How a user-facing entry (app menu, MCP config) should run `jota <args>`.
 * The portable download's `bin/jota` wrapper exports its own path as
 * `JOTA_LAUNCHER`, which is nicer to show and survives a Node upgrade inside
 * the download; without it, the Node binary running now plus the CLI script.
 */
export function launcherInvocation(args: string[], env: NodeJS.ProcessEnv = process.env): Invocation {
  if (env.JOTA_LAUNCHER) return { command: env.JOTA_LAUNCHER, args };
  return { command: process.execPath, args: [cliScriptPath(), ...args] };
}

/** What a login service runs: Node + the CLI directly, no shell wrapper.
 * Same warning flag as `bin/jota`, so node:sqlite's ExperimentalWarning
 * doesn't land in every log. */
export function serveInvocation(): Invocation {
  return { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', cliScriptPath(), 'serve'] };
}

/** Why a login service can't be installed from this process, or null if it can. */
export function loginServiceUnavailableReason(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.ELECTRON_RUN_AS_NODE) return 'running inside the Electron app, which manages its own login item';
  if (!isCompiledBuild) return 'running from source (dev); build the server first';
  if (!['linux', 'darwin', 'win32'].includes(process.platform)) return `unsupported platform ${process.platform}`;
  return null;
}

export function runFilePath(homeDir?: string): string {
  return path.join(getJotaHome(homeDir), 'run.json');
}

export function logsDir(homeDir?: string): string {
  return path.join(getJotaHome(homeDir), 'logs');
}

export function serverLogPath(homeDir?: string): string {
  return path.join(logsDir(homeDir), 'server.log');
}

/** Contents of `run.json`, written by `jota serve` while it runs. */
export interface RunInfo {
  pid: number;
  port: number;
  startedAt: string;
  version: string;
}

export function readRunInfo(homeDir?: string): RunInfo | null {
  try {
    return JSON.parse(fs.readFileSync(runFilePath(homeDir), 'utf8')) as RunInfo;
  } catch {
    return null;
  }
}
