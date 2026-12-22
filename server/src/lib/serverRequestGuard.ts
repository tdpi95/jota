// Server mode's request guard (milestone 51), in place of the loopback one:
// only the configured addresses, and changes only from jota's own pages.

import type { RequestHandler } from 'express';

import { isLoopbackHost, isOwnOrigin } from './localRequestGuard.js';
import { allowedOrigins } from './serverConfig.js';

/** The Host of JOTA_PUBLIC_URL or one of JOTA_EXTRA_URLS (all HTTPS). */
export function isAllowedPublicHost(host: string | undefined): boolean {
  const wanted = host?.toLowerCase().replace(/:443$/, '');
  return wanted !== undefined && allowedOrigins().some((url) => url.host === wanted);
}

export const serverRequestGuard: RequestHandler = (req, res, next) => {
  const port = req.socket.localPort;
  const { host, origin } = req.headers;
  const local = isLoopbackHost(host, port);
  if (!local && !isAllowedPublicHost(host)) {
    res.status(403).json({ error: 'forbidden: this is not an address jota is set up for (JOTA_PUBLIC_URL, JOTA_EXTRA_URLS)' });
    return;
  }
  const reads = req.method === 'GET' || req.method === 'HEAD';
  const sameSite = origin !== undefined && (local ? isOwnOrigin(origin, port) : origin.toLowerCase() === `https://${host!.toLowerCase().replace(/:443$/, '')}`);
  // Browsers send Origin with every change, so one without it isn't ours.
  if (!sameSite && (!reads || origin !== undefined)) {
    res.status(403).json({ error: 'forbidden: cross-origin request' });
    return;
  }
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
};
