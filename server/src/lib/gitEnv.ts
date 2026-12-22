// The environment every git command runs in. Local mode: the user's own git
// setup. Server mode (milestone 51): nothing of the host's (config, SSH key,
// saved credentials), only https and ssh, and links never become links.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from './httpError.js';
import { getJotaHome, getJotaMode } from './jotaHome.js';
import { resolvePublicHostSync } from './netGuard.js';

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function serverEnv(config: Record<string, string>, ssh: string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(GIT_|SSH_|GCM_|JOTA_)/.test(key)) env[key] = value;
  }
  const settings = Object.entries({
    // A link in a pulled commit becomes a small text file.
    'core.symlinks': 'false',
    'core.hooksPath': '/dev/null',
    'core.fsmonitor': 'false',
    'credential.helper': '',
    'http.followRedirects': 'false',
    ...config,
  });
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return {
    ...env,
    GIT_CONFIG_COUNT: String(settings.length),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https:ssh',
    GIT_SSH_COMMAND: ['ssh', '-F', '/dev/null', '-o', 'BatchMode=yes', ...ssh].join(' '),
  };
}

/** For commands that stay on this machine. */
export function gitEnv(): NodeJS.ProcessEnv {
  return getJotaMode() === 'server' ? serverEnv({}, []) : process.env;
}

/** Server mode: a remote must be https:// or ssh://. `git@host:path` is
 * rewritten to ssh://. */
export function normalizeRemoteUrl(raw: string): string {
  const scp = /^([\w.-]+)@([\w.-]+):(?!\/\/)(.+)$/.exec(raw);
  const text = scp ? `ssh://${scp[1]}@${scp[2]}/${scp[3].replace(/^\/+/, '')}` : raw;
  let url: URL | null = null;
  try {
    url = new URL(text);
  } catch {
    /* refused below */
  }
  const safe =
    url !== null &&
    (url.protocol === 'https:' || url.protocol === 'ssh:') &&
    /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*))$/i.test(url.hostname) &&
    !/^-/.test(decodeURIComponent(url.username));
  if (!safe) throw new HttpError('the remote must be an https:// or ssh:// address', 400);
  return text;
}

/** Server mode: the environment for talking to this remote, tied to the
 * address that was checked and to the user's own SSH key. */
export function remoteGitEnv(remoteUrl: string): NodeJS.ProcessEnv {
  const url = new URL(normalizeRemoteUrl(remoteUrl));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const address = resolvePublicHostSync(host);
  if (url.protocol === 'https:') {
    const pin: Record<string, string> = address ? { 'http.curloptResolve': `${host}:${url.port || 443}:${address.includes(':') ? `[${address}]` : address}` } : {};
    return serverEnv(pin, []);
  }
  const { keyFile, knownHosts } = ensureGitKey();
  const options = ['-i', shellQuote(keyFile), '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-o', shellQuote(`UserKnownHostsFile=${knownHosts}`), '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'StrictHostKeyChecking=accept-new'];
  if (address) options.push('-o', `HostName=${address}`, '-o', `HostKeyAlias=${host}`);
  return serverEnv({}, options);
}

/** The current user's SSH key for git, made the first time it's needed.
 * The public half goes into their git host as a deploy key. */
export function ensureGitKey(): { keyFile: string; knownHosts: string; publicKey: string } {
  const dir = path.join(getJotaHome(), 'ssh');
  const keyFile = path.join(dir, 'id_ed25519');
  if (!fs.existsSync(keyFile)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'jota', '-f', keyFile], { stdio: 'ignore' });
    } catch {
      throw new HttpError('ssh-keygen is not installed on this server, so only https:// remotes work', 501);
    }
  }
  return { keyFile, knownHosts: path.join(dir, 'known_hosts'), publicKey: fs.readFileSync(`${keyFile}.pub`, 'utf8').trim() };
}
