import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

// Settings' About section shows this; read once at build/dev-server start so
// the shipped bundle carries just the version string, not package.json.
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// Fixed dev port (5173, Vite's default) so electron/src/main.ts can point a
// BrowserWindow at it without discovering it dynamically. /api is proxied to
// the embedded server, which Electron also launches on a fixed dev port —
// see electron/src/main.ts and PLAN.md "Desktop shell" ("in dev, at the Vite
// dev server URL with the API proxied to the embedded server").
const API_TARGET = 'http://127.0.0.1:4174';

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: API_TARGET,
        // The server only accepts its own Host and Origin (milestone 40,
        // server/src/lib/localRequestGuard.ts). changeOrigin fixes Host;
        // Origin is rewritten only when the page is Vite's own (Origin
        // matches the Host the browser sent to Vite, which Vite itself
        // checks against server.allowedHosts). Any other Origin is passed
        // through untouched, so the server still refuses it.
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const origin = req.headers.origin;
            if (!origin || !req.headers.host) return;
            try {
              if (new URL(origin).host === req.headers.host) proxyReq.setHeader('origin', API_TARGET);
            } catch {
              // malformed Origin: leave it for the server to reject
            }
          });
        },
      },
    },
  },
});
