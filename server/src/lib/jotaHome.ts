// Run mode and app-level paths (milestone 41, PLAN.md "Local mode").
//
// `JOTA_HOME` is the app's own config folder (the workspace registry,
// launcher logs, the run lock). It defaults to `~/.jota`, which is where the
// registry has always lived. `JOTA_MODE` picks between `local` (the desktop
// app on this machine: folder browser and open-in-OS routes exist) and
// `server` (self-hosted, Phase 6 of the self-hosting proposal; those routes
// don't). In server mode every account has its own config folder under
// `JOTA_HOME/users/` (milestone 50); signing in comes with milestone 51.

import os from 'node:os';
import path from 'node:path';

import { currentContext } from './context.js';

export type JotaMode = 'local' | 'server';

export const DEFAULT_PORT = 4174;

export function getJotaMode(env: NodeJS.ProcessEnv = process.env): JotaMode {
  return env.JOTA_MODE === 'server' ? 'server' : 'local';
}

/**
 * The installation's own folder: `JOTA_HOME`, else `~/.jota`. For what
 * belongs to the server rather than a person (run lock, logs, accounts).
 * `homeDir`, when given, is a home directory: tests pass a scratch one.
 */
export function getServerHome(homeDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (homeDir !== undefined) return path.join(homeDir, '.jota');
  if (env.JOTA_HOME) return path.resolve(env.JOTA_HOME);
  return path.join(os.homedir(), '.jota');
}

/**
 * The current user's config folder: their workspace list, preferences, bot
 * and alerts. In local mode that's the installation's folder; in server mode
 * `users/<id>` inside it, and an error when no user is known, so a mistake
 * can't read or write someone else's.
 */
export function getJotaHome(homeDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (homeDir !== undefined || getJotaMode(env) === 'local') return getServerHome(homeDir, env);
  const { userId } = currentContext();
  if (userId === null) throw new Error('no user for this work: refusing to guess whose settings to use');
  return path.join(getServerHome(undefined, env), 'users', userId);
}

/** The port the server listens on: `JOTA_PORT`, then `PORT`, then 4174. Fixed rather than random in local
 * mode, so the browser origin (an installed PWA, `localStorage`) survives
 * restarts. */
export function getPort(env: NodeJS.ProcessEnv = process.env): number {
  for (const value of [env.JOTA_PORT, env.PORT]) {
    const n = Number(value);
    if (value && Number.isInteger(n) && n > 0 && n < 65536) return n;
  }
  return DEFAULT_PORT;
}

/**
 * `JOTA_PUBLIC_URL` (milestone 42): the URL people reach this server at,
 * behind its reverse proxy. Alert links point here; Telegram's webhook needs
 * it to be HTTPS. Null when unset or not an http(s) URL. No trailing slash.
 */
export function getPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.JOTA_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}
