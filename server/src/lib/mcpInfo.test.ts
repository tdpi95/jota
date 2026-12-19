import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { getMcpLaunchInfo } from './mcpInfo.js';

// The three shapes the server runs in: TypeScript source (dev, via tsx),
// compiled `.js` (`node dist/index.js`), and the portable download
// (`JOTA_LAUNCHER` set by `bin/jota`). Fixture URLs go through
// `pathToFileURL` + `path.resolve` so they're valid on Windows too.

test('a .ts caller URL (dev) resolves a .ts entrypoint launched via npx tsx', () => {
  const callerUrl = pathToFileURL(path.resolve('/repo/server/src/routes/system.ts')).href;
  const info = getMcpLaunchInfo(callerUrl, {});

  assert.equal(info.command, 'npx');
  assert.deepEqual(info.args, ['tsx', path.resolve('/repo/server/src/mcp/index.ts')]);
});

test('a .js caller URL (compiled) resolves a .js entrypoint launched via plain node', () => {
  const callerUrl = pathToFileURL(path.resolve('/repo/server/dist/routes/system.js')).href;
  const info = getMcpLaunchInfo(callerUrl, {});

  assert.equal(info.command, 'node');
  assert.deepEqual(info.args, [path.resolve('/repo/server/dist/mcp/index.js')]);
});

test('JOTA_LAUNCHER (the portable download) wins over the caller URL and runs `jota mcp`', () => {
  const callerUrl = pathToFileURL(path.resolve('/opt/jota/server/dist/routes/system.js')).href;
  const info = getMcpLaunchInfo(callerUrl, { JOTA_LAUNCHER: '/opt/jota/bin/jota' });

  assert.deepEqual(info, { command: '/opt/jota/bin/jota', args: ['mcp'] });
});
