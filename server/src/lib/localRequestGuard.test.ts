// Milestone 40: Host/Origin guard, no CORS headers, upload size cap.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { isLoopbackHost, isOwnOrigin } from './localRequestGuard.js';

// Read by routes/attachments.ts at import time, so set before importing the app.
process.env.JOTA_MAX_UPLOAD_MB = '1';
const { createApp } = await import('../index.js');

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawRequest(
  port: number,
  opts: { method?: string; path: string; headers?: Record<string, string>; body?: Buffer | string },
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    // The server may answer (413) before the whole body is sent and close.
    req.on('error', (err: NodeJS.ErrnoException) => (err.code === 'EPIPE' || err.code === 'ECONNRESET' ? undefined : reject(err)));
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

describe('isLoopbackHost', () => {
  test('accepts loopback names on the same port', () => {
    assert.equal(isLoopbackHost('127.0.0.1:4174', 4174), true);
    assert.equal(isLoopbackHost('localhost:4174', 4174), true);
    assert.equal(isLoopbackHost('LOCALHOST:4174', 4174), true);
    assert.equal(isLoopbackHost('[::1]:4174', 4174), true);
    assert.equal(isLoopbackHost('localhost', 80), true);
  });

  test('rejects other names, other ports and junk', () => {
    assert.equal(isLoopbackHost('evil.example:4174', 4174), false);
    assert.equal(isLoopbackHost('127.0.0.1:5173', 4174), false);
    assert.equal(isLoopbackHost('localhost', 4174), false);
    assert.equal(isLoopbackHost('localhost.evil.example:4174', 4174), false);
    assert.equal(isLoopbackHost('127.0.0.2:4174', 4174), false);
    assert.equal(isLoopbackHost('', 4174), false);
    assert.equal(isLoopbackHost(undefined, 4174), false);
    assert.equal(isLoopbackHost('localhost:4174', undefined), false);
  });
});

describe('isOwnOrigin', () => {
  test('accepts http loopback on the same port', () => {
    assert.equal(isOwnOrigin('http://127.0.0.1:4174', 4174), true);
    assert.equal(isOwnOrigin('http://localhost:4174', 4174), true);
  });

  test('rejects other sites, schemes, ports and "null"', () => {
    assert.equal(isOwnOrigin('https://evil.example', 4174), false);
    assert.equal(isOwnOrigin('http://evil.example:4174', 4174), false);
    assert.equal(isOwnOrigin('http://localhost:5173', 4174), false);
    assert.equal(isOwnOrigin('https://localhost:4174', 4174), false);
    assert.equal(isOwnOrigin('null', 4174), false);
    assert.equal(isOwnOrigin('', 4174), false);
  });
});

describe('local request guard over HTTP', () => {
  let server: http.Server;
  let port: number;

  before(async () => {
    server = createApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  test('a same-origin request with the server\'s own Host succeeds', async () => {
    const res = await rawRequest(port, { path: '/api/health', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).ok, true);
    assert.equal(JSON.parse(res.body).app, 'jota');
    const viaLocalhost = await rawRequest(port, {
      path: '/api/health',
      headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` },
    });
    assert.equal(viaLocalhost.status, 200);
  });

  test('no CORS headers are sent, even when another origin asks', async () => {
    const res = await rawRequest(port, { path: '/api/health', headers: { host: `127.0.0.1:${port}` } });
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    const preflight = await rawRequest(port, {
      method: 'OPTIONS',
      path: '/api/workspaces',
      headers: { host: `127.0.0.1:${port}`, origin: 'https://evil.example', 'access-control-request-method': 'GET' },
    });
    assert.equal(preflight.headers['access-control-allow-origin'], undefined);
    assert.equal(preflight.status, 403);
  });

  test('a DNS-rebound Host is refused before any route runs', async () => {
    const res = await rawRequest(port, { path: '/api/workspaces', headers: { host: `evil.example:${port}` } });
    assert.equal(res.status, 403);
    assert.match(res.body, /Host/);
  });

  test('a cross-origin write is refused', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/workspaces',
      headers: { host: `127.0.0.1:${port}`, origin: 'https://evil.example', 'content-type': 'text/plain' },
      body: '{"path":"/tmp/x"}',
    });
    assert.equal(res.status, 403);
    assert.match(res.body, /cross-origin/);
  });

  test('an upload over the size cap gets a 413 with a readable message', async () => {
    const boundary = 'jotaTestBoundary';
    const big = Buffer.alloc(1024 * 1024 + 1, 0x61);
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      big,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/attachments/notes',
      headers: {
        host: `127.0.0.1:${port}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
        'content-length': String(body.length),
      },
      body,
    });
    assert.equal(res.status, 413);
    assert.match(JSON.parse(res.body).error, /1 MB upload limit/);
  });
});

test('the app’s own pages carry the content security policy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-dist-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<p>app</p>');
  fs.writeFileSync(path.join(dir, 'app.js'), '1');
  const saved = process.env.CLIENT_DIST_DIR;
  process.env.CLIENT_DIST_DIR = dir;
  const app = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => app.once('listening', () => resolve()));
  const { port } = app.address() as AddressInfo;
  try {
    for (const page of ['/', '/index.html', '/projects/foo']) {
      const reply = await rawRequest(port, { path: page, headers: { Host: `127.0.0.1:${port}` } });
      assert.equal(reply.status, 200);
      assert.match(String(reply.headers['content-security-policy']), /script-src 'self';.*frame-ancestors 'none'/, page);
    }
  } finally {
    app.close();
    if (saved === undefined) delete process.env.CLIENT_DIST_DIR;
    else process.env.CLIENT_DIST_DIR = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
