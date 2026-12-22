// Keeps links people type in (calendars, WebDAV, git remotes) from reaching
// the server's own network (milestone 51). In server mode an address is
// checked after the DNS lookup and the connection goes to exactly the
// address that was checked, on every redirect too. Local mode isn't limited:
// there the network is the user's own.

import { execFileSync } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

import { HttpError } from './httpError.js';
import { getJotaMode } from './jotaHome.js';
import { readServerSettings } from './serverConfig.js';

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blocked.addSubnet(address, prefix, 'ipv4');
// Only 2000::/3 is public IPv6. Within it: Teredo, documentation and 6to4,
// which can carry a private IPv4 address.
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::', 32], ['2001:db8::', 32], ['2002::', 16]] as const) blocked.addSubnet(address, prefix, 'ipv6');

export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) return blocked.check(address, 'ipv4');
  return !publicV6.check(address, 'ipv6') || blocked.check(address, 'ipv6');
}

const bare = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

function isAllowedHost(host: string): boolean {
  return getJotaMode() === 'local' || readServerSettings().allowedPrivateHosts.some((h) => bare(h) === bare(host));
}

export class PrivateAddressError extends HttpError {
  constructor(host: string) {
    super(`${bare(host)} is on a private network, which this server doesn't allow; an admin can allow it in Settings → Users`, 422, 'private-address');
    this.name = 'PrivateAddressError';
  }
}

function checkAddresses(host: string, addresses: string[]): void {
  if (addresses.some(isPrivateAddress)) throw new PrivateAddressError(host);
}

/** `dns.lookup` that fails on a private address. If a name has several, one
 * private address refuses them all. */
const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, found) => {
    if (err) return callback(err, '', 0);
    try {
      checkAddresses(hostname, found.map((a) => a.address));
    } catch (refused) {
      return callback(refused as Error, '', 0);
    }
    if (options.all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, found);
    callback(null, found[0].address, found[0].family);
  });
};

/** Connection options with the check built in. An address written as a
 * number never goes through DNS, so it's checked here. */
function guard<T extends { host?: string | null }>(options: T): T {
  const host = options.host ?? 'localhost';
  if (isAllowedHost(host)) return options;
  if (net.isIP(bare(host))) checkAddresses(host, [bare(host)]);
  return { ...options, lookup: guardedLookup };
}

class GuardedHttpAgent extends http.Agent {
  createConnection(...[options, callback]: Parameters<http.Agent['createConnection']>): ReturnType<http.Agent['createConnection']> {
    return super.createConnection(guard(options), callback);
  }
}
class GuardedHttpsAgent extends https.Agent {
  createConnection(...[options, callback]: Parameters<https.Agent['createConnection']>): ReturnType<https.Agent['createConnection']> {
    return super.createConnection(guard(options), callback);
  }
}

export const guardedAgents = { httpAgent: new GuardedHttpAgent(), httpsAgent: new GuardedHttpsAgent() };

const MAX_REDIRECTS = 5;

/** GET that follows redirects, each checked like the first. */
export async function guardedGet(url: string, opts: { headers?: Record<string, string>; signal?: AbortSignal; maxRedirects?: number } = {}): Promise<http.IncomingMessage> {
  let target = new URL(url);
  for (let hop = 0; hop <= (opts.maxRedirects ?? MAX_REDIRECTS); hop++) {
    if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('unsupported redirect');
    const secure = target.protocol === 'https:';
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const request = (secure ? https : http).get(
        target,
        { agent: secure ? guardedAgents.httpsAgent : guardedAgents.httpAgent, headers: opts.headers, signal: opts.signal },
        resolve,
      );
      request.once('error', reject);
    });
    const { location } = response.headers;
    if (!location || ![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) return response;
    response.destroy();
    target = new URL(location, target);
  }
  throw new Error('too many redirects');
}

/** For git, which connects by itself: looks the host up, checks it, and
 * returns the address git must then be pinned to. Null when any address is
 * fine. Synchronous, like the git calls it precedes. */
export function resolvePublicHostSync(host: string): string | null {
  if (isAllowedHost(host)) return null;
  const name = bare(host);
  if (net.isIP(name)) {
    checkAddresses(name, [name]);
    return name;
  }
  let addresses: string[];
  try {
    const script = 'require("dns").lookup(process.argv[1],{all:true},(e,a)=>{if(e)process.exit(1);console.log(a.map(x=>x.address).join(" "))})';
    addresses = execFileSync(process.execPath, ['-e', script, '--', name], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(' ')
      .filter(Boolean);
  } catch {
    addresses = [];
  }
  if (addresses.length === 0) throw new HttpError(`could not find the server ${name}`, 422);
  checkAddresses(name, addresses);
  return addresses.find((a) => net.isIPv4(a)) ?? addresses[0];
}
