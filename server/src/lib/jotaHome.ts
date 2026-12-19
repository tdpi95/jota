// Run mode and app-level paths (milestone 41, PLAN.md "Local mode").
//
// `JOTA_HOME` is the app's own config folder (the workspace registry,
// launcher logs, the run lock). It defaults to `~/.jota`, which is where the
// registry has always lived. `JOTA_MODE` picks between `local` (the desktop
// app on this machine: folder browser and open-in-OS routes exist) and
// `server` (self-hosted, Phase 6 of the self-hosting proposal; those routes
// don't). Only `local` exists in practice today; `server` just turns the
// local-only routes off.

import os from 'node:os';
import path from 'node:path';

export type JotaMode = 'local' | 'server';

export const DEFAULT_PORT = 4174;

export function getJotaMode(env: NodeJS.ProcessEnv = process.env): JotaMode {
  return env.JOTA_MODE === 'server' ? 'server' : 'local';
}

/**
 * The app config folder. `homeDir`, when given, is a home directory and the
 * result is `<homeDir>/.jota`: tests pass a scratch home this way, and so
 * did every caller before `JOTA_HOME` existed. Without it, `JOTA_HOME` wins,
 * then `~/.jota`.
 */
export function getJotaHome(homeDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (homeDir !== undefined) return path.join(homeDir, '.jota');
  if (env.JOTA_HOME) return path.resolve(env.JOTA_HOME);
  return path.join(os.homedir(), '.jota');
}

/** The port the server listens on: `JOTA_PORT`, then `PORT` (what Electron
 * and the dev scripts set), then 4174. Fixed rather than random in local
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
