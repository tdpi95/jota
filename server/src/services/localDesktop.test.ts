// Milestone 41: folder browser, open-in-OS checks, local-mode gating, and
// the generated login-service files.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { getJotaHome, getJotaMode, getPort } from '../lib/jotaHome.js';
import { getRegistryPath } from '../lib/workspaces.js';
import {
  OWNER_MARKER,
  renderDesktopEntry,
  renderLaunchAgentPlist,
  renderSystemdUnit,
  renderWindowsHiddenRunner,
  renderWindowsTaskXml,
} from '../lib/loginService.js';
import { createDir, listDirs, openAttachment, openWorkspaceFolder } from './localDesktop.js';
import { addWorkspace } from './workspaces.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-local-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('jotaHome', () => {
  test('JOTA_HOME overrides ~/.jota; an explicit homeDir still wins (tests)', () => {
    assert.equal(getJotaHome(undefined, {}), path.join(os.homedir(), '.jota'));
    assert.equal(getJotaHome(undefined, { JOTA_HOME: '/data/config' }), path.resolve('/data/config'));
    assert.equal(getJotaHome('/scratch/home', { JOTA_HOME: '/data/config' }), path.join('/scratch/home', '.jota'));
    withEnv({ JOTA_HOME: path.join(scratch, 'cfg') }, () => {
      assert.equal(getRegistryPath(), path.join(scratch, 'cfg', 'config.json'));
    });
  });

  test('mode defaults to local; port is JOTA_PORT, then PORT, then 4174', () => {
    assert.equal(getJotaMode({}), 'local');
    assert.equal(getJotaMode({ JOTA_MODE: 'server' }), 'server');
    assert.equal(getJotaMode({ JOTA_MODE: 'nonsense' }), 'local');
    assert.equal(getPort({}), 4174);
    assert.equal(getPort({ PORT: '5000' }), 5000);
    assert.equal(getPort({ PORT: '5000', JOTA_PORT: '6000' }), 6000);
    assert.equal(getPort({ JOTA_PORT: 'abc' }), 4174);
  });
});

describe('folder browser', () => {
  const root = path.join(scratch, 'browse');
  fs.mkdirSync(path.join(root, 'beta'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Alpha'));
  fs.mkdirSync(path.join(root, 'item10'));
  fs.mkdirSync(path.join(root, 'item9'));
  fs.mkdirSync(path.join(root, '.hidden'));
  fs.writeFileSync(path.join(root, 'file.md'), 'not a folder');
  fs.symlinkSync(path.join(root, 'beta'), path.join(root, 'link-to-beta'));
  fs.symlinkSync(path.join(root, 'missing'), path.join(root, 'dangling'));

  test('lists subfolders only, sorted, without hidden ones; follows folder links', () => {
    const listing = listDirs(root);
    assert.equal(listing.path, root);
    assert.equal(listing.parent, scratch);
    assert.deepEqual(
      listing.entries.map((e) => e.name),
      ['Alpha', 'beta', 'item9', 'item10', 'link-to-beta'],
    );
    assert.equal(listing.entries[0].path, path.join(root, 'Alpha'));
  });

  test('defaults to the home folder; / has no parent', () => {
    assert.equal(listDirs(undefined).path, os.homedir());
    assert.equal(listDirs('/').parent, null);
  });

  test('rejects relative paths, files and missing folders', () => {
    assert.throws(() => listDirs('relative/path'), { statusCode: 400 });
    assert.throws(() => listDirs(path.join(root, 'file.md')), { statusCode: 400 });
    assert.throws(() => listDirs(path.join(root, 'nope')), { statusCode: 404 });
  });

  test('creates a folder, refusing duplicates and path tricks', () => {
    assert.deepEqual(createDir(root, '  New one '), { path: path.join(root, 'New one') });
    assert.ok(fs.statSync(path.join(root, 'New one')).isDirectory());
    assert.throws(() => createDir(root, 'New one'), { statusCode: 409 });
    for (const bad of ['', '..', '.', 'a/b', '../escape']) assert.throws(() => createDir(root, bad), { statusCode: 400 });
  });

  test('everything is refused outside local mode', () => {
    withEnv({ JOTA_MODE: 'server' }, () => {
      assert.throws(() => listDirs(root), { statusCode: 404 });
      assert.throws(() => createDir(root, 'x'), { statusCode: 404 });
    });
  });
});

describe('open in OS', () => {
  const home = path.join(scratch, 'home');
  const wsPath = path.join(scratch, 'ws');
  addWorkspace({ path: wsPath, name: 'WS' }, home);

  test('only registered workspace folders can be opened', async () => {
    await assert.rejects(openWorkspaceFolder('/etc', home), { statusCode: 404 });
    await assert.rejects(openWorkspaceFolder('', home), { statusCode: 400 });
  });

  test('attachment paths must be attachments/<known folder>/<one segment>', async () => {
    for (const bad of ['../etc/passwd', 'attachments/notes/../../x', 'attachments/other/x.png', 'attachments/notes/%2e%2e', 'attachments/notes/a%2Fb', 'attachments/notes/%E0%A4%A']) {
      await assert.rejects(openAttachment(bad, home), { statusCode: 400 }, bad);
    }
    await assert.rejects(openAttachment('attachments/notes/missing.png', home), { statusCode: 404 });
  });

  test('refused outside local mode', async () => {
    await withEnv({ JOTA_MODE: 'server' }, async () => {
      await assert.rejects(openWorkspaceFolder(wsPath, home), { statusCode: 404 });
      await assert.rejects(openAttachment('attachments/notes/x.png', home), { statusCode: 404 });
    });
  });
});

describe('login-service files', () => {
  const inv = { command: '/opt/jota dir/runtime/node', args: ['/opt/jota dir/app/server/dist/cli/jota.js', 'serve'] };

  test('systemd unit quotes paths and passes env through', () => {
    const unit = renderSystemdUnit(inv, { JOTA_HOME: '/home/u/100% jota' });
    assert.match(unit, new RegExp(`^# ${OWNER_MARKER}`));
    assert.match(unit, /^ExecStart="\/opt\/jota dir\/runtime\/node" "\/opt\/jota dir\/app\/server\/dist\/cli\/jota.js" "serve"$/m);
    assert.match(unit, /^Environment="JOTA_HOME=\/home\/u\/100%% jota"$/m);
    assert.match(unit, /^Restart=on-failure$/m);
    assert.match(unit, /^RestartPreventExitStatus=2$/m);
    assert.match(unit, /^WantedBy=default.target$/m);
  });

  test('desktop entry escapes Exec and carries the owner marker', () => {
    const entry = renderDesktopEntry({ name: 'Jota', comment: 'c', inv: { command: '/x/bin/jota', args: ['open'] }, icon: '/x/icon-512.png' });
    assert.match(entry, /^Exec="\/x\/bin\/jota" "open"$/m);
    assert.match(entry, /^Icon=\/x\/icon-512.png$/m);
    assert.ok(entry.includes(OWNER_MARKER));
    const tricky = renderDesktopEntry({ name: 'J', comment: 'c', inv: { command: '/a"b/$c', args: [] }, icon: null, autostart: true, env: { JOTA_PORT: '4175' } });
    assert.match(tricky, /^Exec="env" "JOTA_PORT=4175" "\/a\\"b\/\\\$c"$/m);
    assert.match(tricky, /^NoDisplay=true$/m);
  });

  test('LaunchAgent plist escapes XML and only restarts on failure', () => {
    const plist = renderLaunchAgentPlist({ command: '/a&b/node', args: ['cli.js', 'serve'] }, { JOTA_PORT: '4175' }, '/l/launchd.log');
    assert.ok(plist.includes('<string>/a&amp;b/node</string>'));
    assert.ok(plist.includes('<key>JOTA_PORT</key>\n    <string>4175</string>'));
    assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/);
    assert.ok(plist.includes(OWNER_MARKER));
  });

  test('Windows runner and task', () => {
    const vbs = renderWindowsHiddenRunner({ command: 'C:\\jota\\runtime\\node.exe', args: ['C:\\jota\\app\\server\\dist\\cli\\jota.js'] }, { JOTA_PORT: '4175' });
    assert.ok(vbs.includes('cmd = """C:\\jota\\runtime\\node.exe"" ""C:\\jota\\app\\server\\dist\\cli\\jota.js"""'));
    assert.ok(vbs.includes('sh.Environment("PROCESS")("JOTA_PORT") = "4175"'));
    assert.ok(vbs.includes('WScript.Quit sh.Run(cmd, 0, True)'));
    const xml = renderWindowsTaskXml('PC\\me', 'C:\\Users\\me\\.jota\\jota-hidden.vbs');
    assert.ok(xml.includes('<UserId>PC\\me</UserId>'));
    assert.ok(xml.includes('<Arguments>"C:\\Users\\me\\.jota\\jota-hidden.vbs" serve</Arguments>'));
    assert.ok(xml.includes('<RestartOnFailure>'));
  });
});
