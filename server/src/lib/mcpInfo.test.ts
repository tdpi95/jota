import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import { APPIMAGE_MCP_SERVER_FLAG, getMcpLaunchInfo } from './mcpInfo.js';

// Mirrors the three real shapes the Express server actually runs in: this
// module's own `.ts` source (dev, via tsx), its compiled `.js` sibling (a
// plain `node dist/index.js` production run), and a packaged Linux
// AppImage (`$APPIMAGE` set — milestone 18 part 19, fixing the ephemeral
// mount-path bug part 15's fix still had). No fs/child_process needed: the
// function under test only ever looks at the URL string and env object
// it's given.
//
// The two non-AppImage cases build their fixture URL via `pathToFileURL` +
// `path.resolve` rather than a hardcoded `file:///repo/...` string: a bare
// POSIX-style absolute path isn't a valid Windows file URL (no drive
// letter), and the real caller (`import.meta.url`) is always produced the
// same platform-correct way this reconstructs. The AppImage-only fixtures
// below stay hardcoded POSIX paths since `$APPIMAGE` short-circuits before
// `fileURLToPath` is ever reached, and the feature itself is Linux-only.

test('a .ts caller URL (dev) resolves a .ts entrypoint launched via npx tsx', () => {
  const callerUrl = pathToFileURL(path.resolve('/repo/server/src/routes/system.ts')).href;
  const info = getMcpLaunchInfo(callerUrl, {});

  assert.equal(info.command, 'npx');
  assert.deepEqual(info.args, ['tsx', path.resolve('/repo/server/src/mcp/index.ts')]);
});

test('a .js caller URL (compiled, no $APPIMAGE — a plain prod run) resolves a .js entrypoint launched via plain node', () => {
  const callerUrl = pathToFileURL(path.resolve('/repo/server/dist/routes/system.js')).href;
  const info = getMcpLaunchInfo(callerUrl, {});

  assert.equal(info.command, 'node');
  assert.deepEqual(info.args, [path.resolve('/repo/server/dist/mcp/index.js')]);
});

test('$APPIMAGE set (packaged AppImage) ignores the ephemeral resourcesPath entirely and points at the stable AppImage file instead', () => {
  const info = getMcpLaunchInfo('file:///tmp/.mount_Jota1a2b3c/resources/server/dist/routes/system.js', {
    APPIMAGE: '/home/user/Applications/Jota-1.0.0.AppImage',
  });

  assert.equal(info.command, '/home/user/Applications/Jota-1.0.0.AppImage');
  assert.deepEqual(info.args, [APPIMAGE_MCP_SERVER_FLAG, '--ozone-platform=headless', '--disable-gpu']);
});

test('$APPIMAGE takes priority even over a .ts caller URL — the AppImage case can never actually be dev, but the check is env-first regardless', () => {
  const info = getMcpLaunchInfo('file:///repo/server/src/routes/system.ts', { APPIMAGE: '/opt/Jota.AppImage' });

  assert.equal(info.command, '/opt/Jota.AppImage');
  assert.deepEqual(info.args, [APPIMAGE_MCP_SERVER_FLAG, '--ozone-platform=headless', '--disable-gpu']);
});

// Milestone 18 part 39 (superseding part 20's DISPLAY/DBUS env): the
// AppImage relaunch boots Electron's native layer before main.ts runs, so
// it must be told on argv not to touch a display at all — carrying display
// env along broke under GNOME/Xwayland, whose XAUTHORITY cookie file is
// renamed every login. The generated config therefore needs no env, even
// when this server's own process has a display session.

test('$APPIMAGE never carries display/session env along, even when this process has it', () => {
  const info = getMcpLaunchInfo('file:///tmp/.mount_Jota1a2b3c/resources/server/dist/routes/system.js', {
    APPIMAGE: '/home/user/Applications/Jota-1.0.0.AppImage',
    DISPLAY: ':0',
    XAUTHORITY: '/run/user/1000/.mutter-Xwaylandauth.ABC123',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  });

  assert.deepEqual(Object.keys(info), ['command', 'args']);
});
