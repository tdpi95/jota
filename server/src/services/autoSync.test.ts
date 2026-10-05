import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { v2 as webdavServer } from 'webdav-server';

import { withSyncLock } from '../lib/sync/lock.js';
import { commitChange } from '../lib/vaultGit.js';
import { ensureGitRepo, readRegistry } from '../lib/workspaces.js';
import { getAutoSyncStatus, resetAutoSyncState, runAutoSync, setAutoSyncInterval, tick } from './autoSync.js';
import { setRemote } from './sync.js';
import { setConfig } from './webdavSync.js';
import { addWorkspace } from './workspaces.js';

// Same "real thing, not a mock" convention as gitRemote.test.ts and
// webdav.test.ts: a real bare git repo and a real in-process WebDAV server.

function scratchDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function bareRemote(): string {
  const dir = scratchDir('jota-autosync-bare-');
  execFileSync('git', ['init', '--bare'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function cloneOf(remote: string): string {
  const dir = scratchDir('jota-autosync-clone-');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', remote, dir], { stdio: 'ignore' });
  ensureGitRepo(dir);
  return dir;
}

function write(dir: string, rel: string, content: string, commit = true): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), content, 'utf8');
  if (commit) commitChange(dir, { origin: 'api', message: `edit ${rel}`, paths: [rel] });
}

function pushFromClone(clone: string): void {
  execFileSync('git', ['push', 'origin', 'HEAD'], { cwd: clone, stdio: 'ignore' });
}

/** A scratch $HOME with one active workspace; returns both. */
function activeWorkspace(): { homeDir: string; vault: string } {
  const homeDir = scratchDir('jota-autosync-home-');
  const vault = scratchDir('jota-autosync-vault-');
  addWorkspace({ path: vault, name: 'Vault' }, homeDir);
  return { homeDir, vault };
}

/** A workspace pushed to a fresh bare remote with `projects/a.md`. */
function gitWorkspace(): { homeDir: string; vault: string; remote: string } {
  const { homeDir, vault } = activeWorkspace();
  const remote = bareRemote();
  write(vault, 'projects/a.md', 'line one\n');
  setRemote(remote, homeDir);
  execFileSync('git', ['push', '-u', 'origin', 'HEAD'], { cwd: vault, stdio: 'ignore' });
  return { homeDir, vault, remote };
}

const MINUTE = 60_000;

beforeEach(() => resetAutoSyncState());

test('auto sync is off by default and the interval round-trips through the registry', () => {
  const { homeDir } = activeWorkspace();
  assert.deepEqual(getAutoSyncStatus(homeDir), { intervalMinutes: null, running: false, lastRun: null });

  assert.equal(setAutoSyncInterval(15, homeDir).intervalMinutes, 15);
  assert.equal(readRegistry(homeDir).workspaces[0].autoSyncMinutes, 15);

  assert.equal(setAutoSyncInterval(null, homeDir).intervalMinutes, null);
  assert.throws(() => setAutoSyncInterval(2, homeDir), /intervalMinutes must be one of/);
});

test('tick does nothing while auto sync is off or no provider is configured', async () => {
  const { homeDir } = activeWorkspace();
  setAutoSyncInterval(5, homeDir);
  assert.equal(await tick(homeDir), null); // provider: none

  const git = gitWorkspace();
  assert.equal(await tick(git.homeDir), null); // interval off
});

test('git-remote: a due tick pulls the remote commit in, then pushes the local one', async () => {
  const { homeDir, vault, remote } = gitWorkspace();
  setAutoSyncInterval(5, homeDir);

  const other = cloneOf(remote);
  write(other, 'projects/b.md', 'from the other device\n');
  pushFromClone(other);
  write(vault, 'projects/c.md', 'from this device\n');

  const now = Date.now() + 10 * MINUTE; // well past lastSyncedAt
  const run = await tick(homeDir, now);
  assert.ok(run);
  assert.equal(run.ok, true, run.error ?? '');
  assert.deepEqual(run.conflicts, []);
  assert.equal(run.changedLocal, true);
  assert.equal(fs.readFileSync(path.join(vault, 'projects', 'b.md'), 'utf8'), 'from the other device\n');

  execFileSync('git', ['pull'], { cwd: other, stdio: 'ignore' });
  assert.equal(fs.readFileSync(path.join(other, 'projects', 'c.md'), 'utf8'), 'from this device\n');

  // Not due again until the interval has passed since this attempt.
  assert.equal(await tick(homeDir, now + 4 * MINUTE), null);
  assert.ok(await tick(homeDir, now + 6 * MINUTE));
});

test('git-remote: a conflict is reported once as new, skips the push, and leaves the file alone', async () => {
  const { homeDir, vault, remote } = gitWorkspace();
  setAutoSyncInterval(5, homeDir);

  const other = cloneOf(remote);
  write(other, 'projects/a.md', 'their edit\n');
  pushFromClone(other);
  write(vault, 'projects/a.md', 'my edit\n');
  const remoteHeadBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: remote, encoding: 'utf8' });

  const first = await runAutoSync(homeDir);
  assert.ok(first);
  assert.equal(first.ok, true);
  assert.deepEqual(first.conflicts, ['projects/a.md']);
  assert.deepEqual(first.newConflicts, ['projects/a.md']);
  assert.equal(fs.readFileSync(path.join(vault, 'projects', 'a.md'), 'utf8'), 'my edit\n');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: remote, encoding: 'utf8' }), remoteHeadBefore);

  const second = await runAutoSync(homeDir);
  assert.ok(second);
  assert.deepEqual(second.conflicts, ['projects/a.md']);
  assert.deepEqual(second.newConflicts, []);
  assert.deepEqual(getAutoSyncStatus(homeDir).lastRun, second);
});

test('git-remote: a failing remote is recorded as an error run, not thrown', async () => {
  const { homeDir, remote } = gitWorkspace();
  fs.rmSync(remote, { recursive: true, force: true });

  const run = await runAutoSync(homeDir);
  assert.ok(run);
  assert.equal(run.ok, false);
  assert.match(run.error ?? '', /pull failed/);
});

let httpServer: Server;
let davServer: InstanceType<typeof webdavServer.WebDAVServer>;
let remoteRoot: string;
let davUrl: string;

before(async () => {
  remoteRoot = scratchDir('jota-autosync-dav-');
  const userManager = new webdavServer.SimpleUserManager();
  const user = userManager.addUser('alice', 'secret', false);
  const privilegeManager = new webdavServer.SimplePathPrivilegeManager();
  privilegeManager.setRights(user, '/', ['all']);
  davServer = new webdavServer.WebDAVServer({
    httpAuthentication: new webdavServer.HTTPBasicAuthentication(userManager, 'jota-test'),
    privilegeManager,
    rootFileSystem: new webdavServer.PhysicalFileSystem(remoteRoot),
  });
  // Not `davServer.start(0)`: webdav-server reads a port of 0 as "unset" and
  // falls back to its default 1900, so two test files using it at once
  // collide and the second never starts. Serve it on a real ephemeral port.
  httpServer = http.createServer((req, res) => davServer.executeRequest(req, res));
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  davUrl = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
});

after(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
});

test('webdav: one run pulls the server-only file down and pushes the local-only one up', async () => {
  const { homeDir, vault } = activeWorkspace();
  setConfig({ url: davUrl, username: 'alice', password: 'secret' }, homeDir);
  fs.mkdirSync(path.join(remoteRoot, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(remoteRoot, 'projects', 'server.md'), 'from the server\n');
  write(vault, 'projects/local.md', 'from this device\n', false);

  const run = await runAutoSync(homeDir);
  assert.ok(run);
  assert.equal(run.ok, true, run.error ?? '');
  assert.equal(run.changedLocal, true);
  assert.deepEqual(run.conflicts, []);
  assert.equal(fs.readFileSync(path.join(vault, 'projects', 'server.md'), 'utf8'), 'from the server\n');
  assert.equal(fs.readFileSync(path.join(remoteRoot, 'projects', 'local.md'), 'utf8'), 'from this device\n');
});

test('withSyncLock runs calls for the same workspace one at a time, in order', async () => {
  const order: string[] = [];
  const slow = withSyncLock('/ws', async () => {
    order.push('a:start');
    await new Promise((r) => setTimeout(r, 20));
    order.push('a:end');
    throw new Error('a failed');
  });
  const fast = withSyncLock('/ws', async () => {
    order.push('b');
    return 'b';
  });
  await assert.rejects(slow, /a failed/);
  assert.equal(await fast, 'b');
  assert.deepEqual(order, ['a:start', 'a:end', 'b']);
});
