// The content security policy for the app's own pages. If a note or a bug
// ever got a script into the page, the browser wouldn't run it, and couldn't
// send what it reads to another site through a request.
//
// - Styles may be inline: the editor and React set them.
// - Images may come from anywhere: notes can show remote ones.
// - The two outside addresses are the weather and its place search
//   (client/src/lib/weather.ts). A new one must be added here.

import type { Response } from 'express';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https: http:",
  "connect-src 'self' https://api.open-meteo.com https://nominatim.openstreetmap.org",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function setPageHeaders(res: Response): void {
  res.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
}
