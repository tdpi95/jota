// Loopback request guard (milestone 40, PLAN.md "Local server hardening").
//
// The server binds to 127.0.0.1 and has no login, so the only thing between a
// web page open in the user's browser and the vault is the browser's own
// same-origin policy. Two holes remain once CORS is gone:
//
// - DNS rebinding: a page on evil.example re-points its own hostname at
//   127.0.0.1, so the browser treats requests to the server as same-origin.
//   The `Host` header still says evil.example, so we only accept a loopback
//   name with this server's own port.
// - Cross-site writes: a page can't read our responses without CORS headers,
//   but it can still send a "simple" POST (form or text/plain body). Browsers
//   attach `Origin` to those, so any `Origin` other than our own is refused.
//
// The port to match is the socket's local port, not a configured value, so
// this works on a random port (packaged Electron) and in tests.

import type { RequestHandler } from 'express';

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True when `host` (a `Host` header value, or a URL's `host`) is a loopback
 * name on exactly `port`. No port means 80, as in HTTP. */
export function isLoopbackHost(host: string | undefined, port: number | undefined): boolean {
  if (!host || port === undefined) return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(host.toLowerCase());
  if (!match) return false;
  return LOOPBACK_HOSTNAMES.has(match[1]) && Number(match[2] ?? 80) === port;
}

/** True when `origin` (an `Origin` header value) is this server itself. */
export function isOwnOrigin(origin: string, port: number | undefined): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false; // includes the literal "null" sent by sandboxed frames and file:// pages
  }
  return url.protocol === 'http:' && isLoopbackHost(url.host, port);
}

export const localRequestGuard: RequestHandler = (req, res, next) => {
  const port = req.socket.localPort;
  if (!isLoopbackHost(req.headers.host, port)) {
    res.status(403).json({ error: 'forbidden: unexpected Host header' });
    return;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !isOwnOrigin(origin, port)) {
    res.status(403).json({ error: 'forbidden: cross-origin request' });
    return;
  }
  next();
};
