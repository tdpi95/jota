// Server mode's settings (milestone 51): the environment, and `server.json`
// for what an admin changes in the app.

import path from 'node:path';

import { getJotaMode, getServerHome } from './jotaHome.js';
import { readPrivateJson, writePrivateJson } from './privateFile.js';

type Env = NodeJS.ProcessEnv;

/** Folder holding every account's workspaces, one subfolder per username. */
export function getWorkspacesRoot(env: Env = process.env): string {
  const root = env.JOTA_WORKSPACES_ROOT?.trim();
  if (!root || !path.isAbsolute(root)) throw new Error('JOTA_WORKSPACES_ROOT must be set to an absolute path in server mode');
  return path.resolve(root);
}

export function getHost(env: Env = process.env): string {
  return env.JOTA_HOST?.trim() || '127.0.0.1';
}

function configuredUrls(env: Env): string[] {
  return [env.JOTA_PUBLIC_URL ?? '', ...(env.JOTA_EXTRA_URLS ?? '').split(',')].map((u) => u.trim()).filter(Boolean);
}

/** Origins people may use jota at: JOTA_PUBLIC_URL and JOTA_EXTRA_URLS. */
export function allowedOrigins(env: Env = process.env): URL[] {
  return configuredUrls(env).flatMap((u) => {
    try {
      return [new URL(u)];
    } catch {
      return [];
    }
  });
}

/** `password`: jota's own login. `proxy`: a trusted reverse proxy signs
 * people in and names them in a header. */
export function getAuthMethod(env: Env = process.env): 'password' | 'proxy' {
  return env.JOTA_AUTH?.trim() === 'proxy' ? 'proxy' : 'password';
}

export function getAuthHeader(env: Env = process.env): string {
  return env.JOTA_AUTH_HEADER?.trim() || 'Remote-User';
}

/** Addresses whose X-Forwarded-For (and login header) are believed. */
export function getTrustedProxies(env: Env = process.env): string[] {
  return (env.JOTA_TRUSTED_PROXY?.trim() || 'loopback').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Refuses to start on settings that would leave accounts exposed. */
export function checkServerSettings(host: string, env: Env = process.env): void {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (getJotaMode(env) === 'local') {
    if (!local) throw new Error('local mode has no login, so it only listens on this machine: set JOTA_MODE=server to use JOTA_HOST');
    return;
  }
  getWorkspacesRoot(env);
  if (env.JOTA_AUTH && !['password', 'proxy'].includes(env.JOTA_AUTH.trim())) throw new Error('JOTA_AUTH must be password or proxy');
  const urls = configuredUrls(env);
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(`not a valid address: ${raw}`);
    }
    if (url.protocol !== 'https:') throw new Error(`${raw} must start with https://: passwords would cross the network readable`);
    if (url.pathname !== '/' || url.search || url.hash) throw new Error(`${raw} must be just the address, without a path`);
  }
  if (!local && !env.JOTA_PUBLIC_URL?.trim()) throw new Error('JOTA_PUBLIC_URL must be set when jota can be reached from other machines');
}

export interface ServerSettings {
  /** Hosts on private networks that sync and calendars may still reach. */
  allowedPrivateHosts: string[];
}

const settingsFile = () => path.join(getServerHome(), 'server.json');

export function readServerSettings(): ServerSettings {
  const raw = readPrivateJson<Partial<ServerSettings>>(settingsFile());
  return { allowedPrivateHosts: Array.isArray(raw?.allowedPrivateHosts) ? raw.allowedPrivateHosts : [] };
}

export function writeServerSettings(settings: ServerSettings): void {
  writePrivateJson(settingsFile(), settings);
}
