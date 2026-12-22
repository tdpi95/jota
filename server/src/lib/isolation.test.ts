// Milestone 51: signing in, and one account never reaching another's data.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';

import type { Router } from 'express';

import { API_ROUTERS, createApp } from '../index.js';
import * as accounts from '../services/accounts.js';
import { connectAlertBot } from '../services/alertBot.js';
import { prepareFirstRun } from '../services/auth.js';
import { createNote } from '../services/notes.js';
import { createProject } from '../services/projects.js';
import { setRemote } from '../services/sync.js';
import { createTask } from '../services/tasks.js';
import { addWorkspace, getActiveWorkspace } from '../services/workspaces.js';
import { runAsUser } from './context.js';
import { resetDiskUsage } from './diskUsage.js';
import { gitEnv, normalizeRemoteUrl, remoteGitEnv } from './gitEnv.js';
import { guardedGet, isPrivateAddress } from './netGuard.js';
import { hashPassword } from './password.js';
import { resetAttempts } from './rateLimit.js';
import { checkServerSettings, writeServerSettings } from './serverConfig.js';
import { createSession, sessionUser } from './sessions.js';
import { readUsers, writeUsers } from './users.js';
import { isValidSyncPath } from './sync/webdav.js';
import { getDiff, getHeadCommit } from './vaultGit.js';
import { readRegistry, writeRegistry } from './workspaces.js';

const PUBLIC = 'jota.example.com';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-accounts-'));
const savedEnv = { ...process.env };
let home = '';
let root = '';
let n = 0;
let app: Server;
let port = 0;

beforeEach(async () => {
  home = path.join(scratch, `home${++n}`);
  root = path.join(scratch, `root${n}`);
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  Object.assign(process.env, { JOTA_MODE: 'server', JOTA_HOME: home, JOTA_WORKSPACES_ROOT: root, JOTA_PUBLIC_URL: `https://${PUBLIC}` });
  resetAttempts();
  resetDiskUsage();
  app = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => app.once('listening', () => resolve()));
  port = (app.address() as AddressInfo).port;
});
afterEach(() => {
  app.closeAllConnections();
  app.close();
  for (const key of Object.keys(process.env)) if (key.startsWith('JOTA_') && savedEnv[key] === undefined) delete process.env[key];
  Object.assign(process.env, savedEnv);
});
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

interface Reply {
  status: number;
  text: string;
  body: Record<string, any>;
  cookie: string | null;
  headers: http.IncomingHttpHeaders;
}

/** As a browser at the public address, through the reverse proxy. */
function call(method: string, route: string, opts: { cookie?: string | null; body?: unknown; headers?: Record<string, string | undefined> } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: PUBLIC, 'Content-Type': 'application/json' };
    if (method !== 'GET') headers.Origin = `https://${PUBLIC}`;
    if (opts.cookie) headers.Cookie = opts.cookie;
    for (const [key, value] of Object.entries(opts.headers ?? {})) {
      if (value === undefined) delete headers[key];
      else headers[key] = value;
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: `/api${route}`, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (d) => (text += d));
      res.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode!, text, body, cookie: res.headers['set-cookie']?.[0].split(';')[0] ?? null, headers: res.headers });
      });
    });
    req.on('error', (err) => reject(new Error(`${method} ${route}: ${err.message}`)));
    req.end(method === 'GET' ? undefined : JSON.stringify(opts.body ?? {}));
  });
}

const PASSWORD = 'correct horse battery';
let passwordHash: string | null = null;

/** An account that has already chosen its password. */
async function account(username: string, extra: Partial<accounts.NewAccount> = {}): Promise<string> {
  passwordHash ??= await hashPassword(PASSWORD);
  const { account } = await accounts.createAccount({ username, ...extra });
  accounts.patchUser(account.id, () => ({ passwordHash, temporaryUntil: null }));
  return account.id;
}
const signIn = (login: string, password = PASSWORD, headers = {}) => call('POST', '/auth/login', { body: { login, password }, headers });
const cookieFor = (id: string) => `__Host-jota=${createSession(id)}`;

describe('accounts', () => {
  test('first run: the setup code from the log makes the first admin, once', async () => {
    const lines: string[] = [];
    prepareFirstRun((line) => lines.push(line));
    const code = /code: (\S+)$/.exec(lines[0])![1];
    assert.equal((await call('GET', '/auth/status')).body.setupNeeded, true);
    const body = { username: 'An', password: PASSWORD };
    assert.equal((await call('POST', '/auth/setup', { body: { ...body, code: 'aaaa-aaaa-aaaa' } })).status, 403);
    assert.equal((await call('POST', '/auth/setup', { body: { ...body, code, password: 'short' } })).status, 400);
    const done = await call('POST', '/auth/setup', { body: { ...body, code } });
    assert.equal(done.status, 204);
    const status = await call('GET', '/auth/status', { cookie: done.cookie });
    assert.equal(status.body.account.username, 'an');
    assert.equal(status.body.account.role, 'admin');
    assert.equal((await call('POST', '/auth/setup', { body: { ...body, username: 'x', code } })).status, 409);
  });

  test('an admin adds someone, who must replace the temporary password first', async () => {
    const admin = cookieFor(await account('boss', { role: 'admin' }));
    const made = await call('POST', '/users', { cookie: admin, body: { email: 'Bình.Trần@Example.com' } });
    assert.equal(made.status, 201);
    assert.equal(made.body.account.username, 'binh.tran');
    const temporary = made.body.temporaryPassword;
    assert.ok(!made.text.includes('scrypt') && !fs.readFileSync(path.join(home, 'users.json'), 'utf8').includes(temporary));

    const { cookie } = await signIn('bình.trần@example.com', temporary);
    assert.ok(cookie);
    const blocked = await call('GET', '/workspaces', { cookie });
    assert.deepEqual([blocked.status, blocked.body.code], [403, 'change-password']);
    assert.equal((await call('POST', '/auth/password', { cookie, body: { currentPassword: temporary, newPassword: temporary } })).status, 400);
    const changed = await call('POST', '/auth/password', { cookie, body: { currentPassword: temporary, newPassword: PASSWORD } });
    assert.equal(changed.status, 204);
    assert.equal((await call('GET', '/workspaces', { cookie })).status, 401, 'the old session ended');
    assert.equal((await call('GET', '/workspaces', { cookie: changed.cookie })).status, 200);
    assert.equal((await signIn('BINH.TRAN')).status, 204, 'by username too');
  });

  test('wrong, unknown, disabled and expired sign-ins', async () => {
    const id = await account('an');
    await account('boss', { role: 'admin' });
    const wrong = await signIn('an', 'not the password');
    const unknown = await signIn('nobody', 'not the password');
    assert.equal(wrong.status, 401);
    assert.equal(wrong.text, unknown.text);
    const { cookie } = await signIn('an');
    assert.equal((await call('GET', '/workspaces', { cookie })).status, 200);
    accounts.updateAccount(id, { disabled: true });
    assert.equal((await call('GET', '/workspaces', { cookie })).status, 401);
    assert.equal((await signIn('an')).text, wrong.text);
    accounts.updateAccount(id, { disabled: false });
    assert.equal((await call('GET', '/workspaces', { cookie })).status, 401, 'signed out for good');
    const { temporaryPassword } = await accounts.resetPassword(id);
    accounts.patchUser(id, () => ({ temporaryUntil: new Date(Date.now() - 1000).toISOString() }));
    assert.equal((await signIn('an', temporaryPassword)).body.code, 'temporary-expired');
  });

  test('guessing is stopped, per address, whichever name is used', async () => {
    await account('an', { email: 'an@example.com' });
    const from = (ip: string) => ({ 'X-Forwarded-For': ip });
    const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => signIn(i % 2 ? 'an' : 'an@example.com', 'guess guess', from('1.2.3.4'))));
    assert.equal(tries.filter((r) => r.status === 429).length, 2);
    const right = await signIn('an', PASSWORD, from('1.2.3.4'));
    assert.equal(right.status, 429);
    assert.ok(Number(right.headers['retry-after']) > 0);
    assert.equal((await signIn('an', PASSWORD, from('5.6.7.8'))).status, 204, 'the owner elsewhere still gets in');
  });

  test('sign out here, and everywhere', async () => {
    const id = await account('an');
    const [a, b, c] = [cookieFor(id), cookieFor(id), cookieFor(id)];
    await call('POST', '/auth/logout', { cookie: a });
    assert.equal((await call('GET', '/workspaces', { cookie: a })).status, 401);
    assert.equal((await call('GET', '/workspaces', { cookie: b })).status, 200);
    await call('POST', '/auth/logout', { cookie: b, body: { everywhere: true } });
    assert.equal((await call('GET', '/workspaces', { cookie: c })).status, 401);
    const token = createSession(id);
    assert.equal(sessionUser(token, Date.now() + 31 * 86_400_000), null, 'expires when unused');
    assert.ok(!fs.readFileSync(path.join(home, 'sessions.json'), 'utf8').includes(token));
  });

  test('names, the last admin, and folders left behind', async () => {
    const boss = await account('boss', { role: 'admin' });
    const an = await account('an');
    for (const username of ['..', 'a/b', 'a..b', '.a', 'a.', 'an@x', 'con', 'ân']) await assert.rejects(accounts.createAccount({ username }), /username/, username);
    await assert.rejects(accounts.createAccount({ username: 'AN' }), /taken/);
    assert.throws(() => accounts.updateAccount(boss, { role: 'user' }), /at least one active admin/);
    assert.throws(() => accounts.updateAccount(boss, { disabled: true }), /at least one active admin/);
    assert.throws(() => accounts.deleteAccount(boss, true), /at least one active admin/);
    runAsUser(an, () => addWorkspace({ name: 'home' }));
    accounts.deleteAccount(an, false);
    assert.ok(fs.existsSync(path.join(root, 'an', 'home')));
    assert.ok(!fs.existsSync(path.join(home, 'users', an)));
    await assert.rejects(accounts.createAccount({ username: 'an' }), (err: { code?: string }) => err.code === 'folder-exists');
    assert.equal((await accounts.createAccount({ email: 'an@example.com' })).account.username, 'an2');
    const again = (await accounts.createAccount({ username: 'an', useExistingFolder: true })).account.id;
    accounts.deleteAccount(again, true);
    assert.ok(!fs.existsSync(path.join(root, 'an')));
  });

  test('sign-in through a proxy only counts from the proxy', async () => {
    process.env.JOTA_AUTH = 'proxy';
    assert.equal((await accounts.createAccount({ username: 'an' })).temporaryPassword, null);
    assert.equal((await call('GET', '/workspaces', { headers: { 'Remote-User': 'an' } })).status, 200);
    assert.equal((await call('GET', '/workspaces', { headers: { 'Remote-User': 'nobody' } })).status, 401);
    app.close();
    process.env.JOTA_TRUSTED_PROXY = '10.9.9.9';
    app = createApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => app.once('listening', () => resolve()));
    port = (app.address() as AddressInfo).port;
    assert.equal((await call('GET', '/workspaces', { headers: { 'Remote-User': 'an' } })).status, 401);
  });
});

describe('requests', () => {
  test('only the configured address, and changes only from jota’s own pages', async () => {
    const cookie = cookieFor(await account('an'));
    assert.equal((await call('GET', '/workspaces', { cookie, headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await call('GET', '/workspaces', { cookie, headers: { Host: `localhost:${port}` } })).status, 401, 'the secure cookie is not read on localhost');
    for (const Origin of ['https://evil.example', `http://${PUBLIC}`, `https://${PUBLIC}.evil.example`, 'null', undefined]) {
      assert.equal((await call('POST', '/workspaces', { cookie, body: { name: 'x' }, headers: { Origin } })).status, 403, String(Origin));
    }
    assert.equal((await call('POST', '/workspaces', { cookie, body: { name: 'x' } })).status, 201);
    const set = (await signIn('an')).headers['set-cookie']![0];
    for (const flag of [/^__Host-jota=/, /HttpOnly/, /Secure/, /SameSite=Lax/, /Path=\//]) assert.match(set, flag);
  });

  test('settings that would leave the server open are refused', () => {
    const ok = { JOTA_MODE: 'server', JOTA_WORKSPACES_ROOT: '/srv/jota', JOTA_PUBLIC_URL: 'https://jota.example.com' };
    checkServerSettings('0.0.0.0', ok);
    assert.throws(() => checkServerSettings('0.0.0.0', {}), /local mode/);
    assert.throws(() => checkServerSettings('0.0.0.0', { ...ok, JOTA_PUBLIC_URL: '' }), /JOTA_PUBLIC_URL/);
    assert.throws(() => checkServerSettings('0.0.0.0', { ...ok, JOTA_PUBLIC_URL: 'http://192.168.1.5' }), /https/);
    assert.throws(() => checkServerSettings('0.0.0.0', { ...ok, JOTA_WORKSPACES_ROOT: 'data' }), /absolute/);
  });
});

// --- Between accounts ---

const MARKER = 'BINH-PRIVATE-TEXT';

function treeHash(dir: string): string {
  const hash = crypto.createHash('sha256');
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else hash.update(full).update(fs.readFileSync(full));
    }
  };
  walk(dir);
  return hash.digest('hex');
}

function allRoutes(): { method: string; route: string }[] {
  return API_ROUTERS.flatMap(([mount, router]) =>
    (router as Router).stack.flatMap((layer) => {
      const route = layer.route as unknown as { path: string; methods: Record<string, boolean> } | undefined;
      if (!route) return [];
      return Object.keys(route.methods).map((m) => ({ method: m.toUpperCase(), route: `${mount.slice('/api'.length)}${route.path === '/' ? '' : route.path}` }));
    }),
  );
}

async function twoAccounts() {
  const an = await account('an');
  const binh = await account('binh');
  const own = runAsUser(an, () => addWorkspace({ name: 'home' }));
  const theirs = runAsUser(binh, () => {
    const ws = addWorkspace({ name: 'home' });
    const project = createProject(ws.path, { name: `${MARKER} project` });
    const task = createTask(ws.path, project.slug, { text: MARKER });
    const note = createNote(ws.path, { title: 'secret', body: MARKER });
    return { ...ws, task: task.id, project: project.slug, note: note.slug };
  });
  return { an, binh, own, theirs, cookie: cookieFor(an) };
}

describe('isolation', () => {
  test('every route: nothing without signing in, nothing in another account’s workspace', async () => {
    const { theirs, cookie, binh } = await twoAccounts();
    const routes = allRoutes();
    assert.ok(routes.length > 80, `only ${routes.length} routes found`);
    const before = treeHash(root) + treeHash(path.join(home, 'users'));
    for (const { method, route } of routes) {
      const url = route.replace(/:\w+/g, 'x');
      assert.equal((await call(method, url)).status, 401, `${method} ${route} signed out`);
      const reply = await call(method, url, { cookie, headers: { 'X-Jota-Workspace': theirs.id } });
      assert.equal(reply.status, 404, `${method} ${route}`);
    }
    assert.equal(treeHash(root) + treeHash(path.join(home, 'users')), before);
    const admin = cookieFor(await account('boss', { role: 'admin' }));
    assert.equal((await call('GET', '/notes', { cookie: admin, headers: { 'X-Jota-Workspace': theirs.id } })).status, 404, 'admins too');
    assert.equal((await call('PATCH', `/users/${binh}`, { cookie, body: { role: 'admin' } })).status, 404, 'not an admin');
  });

  test('every route: another account’s ids and paths lead nowhere', async () => {
    const { binh, own, theirs, cookie } = await twoAccounts();
    const userDir = path.join(home, 'users', binh);
    const before = treeHash(theirs.path) + treeHash(userDir);
    const escape = '..%2F..%2F..%2Fbinh%2Fhome';
    const values = [theirs.id, theirs.task, theirs.project, theirs.note, binh, getHeadCommit(theirs.path)!, `${escape}%2Fnotes%2Fsecret`, `${escape}%2Fprojects%2F${theirs.project}`, `${escape}%2Fnotes%2Fsecret.md`, '--output=x'];
    for (const { method, route } of allRoutes()) {
      // Without a parameter there's nothing to point elsewhere.
      if (!route.includes(':')) continue;
      for (const value of values) {
        const reply = await call(method, route.replace(/:\w+/g, value), { cookie, headers: { 'X-Jota-Workspace': own.id }, body: { text: 'x', title: 'x', name: 'x', body: 'x', status: 'done', to: value } });
        assert.ok(!reply.text.includes(MARKER), `${method} ${route} with ${value} shows their text`);
        assert.ok(reply.status < 500, `${method} ${route} with ${value}: ${reply.status} ${reply.text}`);
      }
    }
    assert.equal(treeHash(theirs.path) + treeHash(userDir), before, 'their files are untouched');
  });

  test('a workspace only comes from the user’s own folder', async () => {
    const { an, own, theirs, cookie } = await twoAccounts();
    assert.equal((await call('POST', '/workspaces', { cookie, body: { path: theirs.path } })).status, 400);
    const sneaky = await call('POST', '/workspaces', { cookie, body: { name: '../binh/home' } });
    assert.equal(path.dirname(sneaky.body.workspace.path), path.join(root, 'an'));
    // Even if the settings file says otherwise.
    runAsUser(an, () => {
      const registry = readRegistry();
      registry.workspaces.find((w) => w.id === own.id)!.path = theirs.path;
      writeRegistry(registry);
    });
    assert.equal((await call('GET', '/notes', { cookie, headers: { 'X-Jota-Workspace': own.id } })).status, 403);
  });

  test('links are not followed, whether to a file, a folder or a repository', async () => {
    const { an, theirs } = await twoAccounts();
    const dir = path.join(root, 'an');
    const add = (name: string) => runAsUser(an, () => addWorkspace({ name }));
    fs.mkdirSync(path.join(dir, 'one', 'notes'), { recursive: true });
    fs.symlinkSync(path.join(theirs.path, 'notes', 'secret.md'), path.join(dir, 'one', 'notes', 'mine.md'));
    assert.throws(() => add('one'), /contains a link/);
    fs.symlinkSync(theirs.path, path.join(dir, 'two'));
    assert.throws(() => add('two'), /outside your folder/);
    fs.mkdirSync(path.join(dir, 'three'));
    fs.writeFileSync(path.join(dir, 'three', '.git'), `gitdir: ${theirs.path}/.git\n`);
    assert.throws(() => add('three'), /contains a link/);

    // A pulled commit with a link in it: git writes it as a text file.
    const source = path.join(scratch, `source${n}`);
    execFileSync('git', ['init', '-q', source]);
    fs.symlinkSync(theirs.path, path.join(source, 'link'));
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', '-C', source, 'add', '-A']);
    execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', '-C', source, 'commit', '-qm', 'x']);
    const clone = path.join(scratch, `clone${n}`);
    execFileSync('git', ['clone', '-q', source, clone], { env: { ...gitEnv(), GIT_ALLOW_PROTOCOL: 'file' } });
    assert.ok(fs.lstatSync(path.join(clone, 'link')).isFile());
  });

  test('git remotes: only https and ssh, nothing private, no host credentials', async () => {
    const { an, theirs } = await twoAccounts();
    runAsUser(an, () => {
      for (const url of [theirs.path, `file://${theirs.path}`, 'ext::sh -c id', 'http://example.com/a.git', 'git://example.com/a', '-oProxyCommand=id', 'ssh://-oProxyCommand=id/x']) {
        assert.throws(() => setRemote(url), /https:\/\/ or ssh:\/\//, url);
      }
      for (const url of ['https://127.0.0.1/a.git', 'https://[::1]/a.git', 'ssh://git@192.168.1.4/a.git', 'git@10.0.0.1:me/a.git', 'https://localhost/a.git']) {
        assert.throws(() => setRemote(url), /private network/, url);
      }
      assert.equal(normalizeRemoteUrl('git@github.com:me/vault.git'), 'ssh://git@github.com/me/vault.git');
      const https = remoteGitEnv('https://93.184.216.34/a.git');
      assert.ok(Object.values(https).includes('93.184.216.34:443:93.184.216.34'));
      assert.equal(https.GIT_CONFIG_GLOBAL, '/dev/null');
      const ssh = remoteGitEnv('git@93.184.216.34:me/a.git').GIT_SSH_COMMAND!;
      assert.ok(ssh.includes(path.join(home, 'users', an, 'ssh', 'id_ed25519')) && ssh.includes('IdentityAgent=none'));
      assert.throws(() => getDiff(getActiveWorkspace()!.path, '--output=/tmp/x'), /not a valid commit/);
      // Even a remote written straight into the workspace's git config.
      const ws = getActiveWorkspace()!;
      execFileSync('git', ['remote', 'add', 'origin', theirs.path], { cwd: ws.path });
      assert.throws(() => execFileSync('git', ['fetch', 'origin'], { cwd: ws.path, env: gitEnv(), stdio: 'pipe' }), /not allowed/);
    });
  });

  test('file names from a WebDAV server stay inside the workspace', () => {
    for (const name of ['../../binh/home/notes/secret.md', 'notes/../../x.md', '/etc/passwd', 'notes\\..\\..\\x.md', '.git/config']) assert.ok(!isValidSyncPath(name), name);
    assert.ok(isValidSyncPath('notes/a.md'));
  });

  test('links to the server’s own network are refused, also after a redirect', async () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.0.9', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:10.0.0.1', '::ffff:7f00:1', 'fe80::1', 'fd00::1', '64:ff9b::a00:1', '2002:a00:1::']) assert.ok(isPrivateAddress(a), a);
    for (const a of ['93.184.216.34', '172.32.0.1', '2606:2800:220:1::1']) assert.ok(!isPrivateAddress(a), a);
    const { cookie } = await twoAccounts();
    let hits = 0;
    const inside = http.createServer((req, res) => {
      hits += 1;
      if (req.url === '/redirect') res.writeHead(302, { Location: `http://127.0.0.1:${(inside.address() as AddressInfo).port}/` }).end();
      else res.end('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nEND:VCALENDAR\r\n');
    });
    await new Promise<void>((resolve) => inside.listen(0, '127.0.0.1', resolve));
    const at = `${(inside.address() as AddressInfo).port}`;
    try {
      for (const host of ['127.0.0.1', 'localhost', '2130706433', '[::ffff:127.0.0.1]']) {
        assert.equal((await call('POST', '/schedule/feeds', { cookie, body: { url: `http://${host}:${at}/` } })).status, 422, host);
        const dav = await call('POST', '/vault/webdav/test', { cookie, body: { url: `http://${host}:${at}/`, username: 'x', password: 'x' } });
        assert.match(dav.text, /private network/, host);
      }
      assert.equal(hits, 0);
      writeServerSettings({ allowedPrivateHosts: ['localhost'] });
      assert.equal((await call('POST', '/schedule/feeds', { cookie, body: { url: `http://localhost:${at}/` } })).status, 201);
      hits = 0;
      await assert.rejects(guardedGet(`http://localhost:${at}/redirect`), /private network/);
      assert.equal(hits, 1);
    } finally {
      inside.close();
    }
  });

  test('a bot serves one account; a full account can still write text', async () => {
    const { an, binh, own, cookie } = await twoAccounts();
    runAsUser(binh, () => {
      const registry = readRegistry();
      registry.alertBot = { channel: 'telegram', token: '42:first', botName: 'b', chatId: '1', pairingCode: null, pairingExpiresAt: null, telegramMode: 'polling', webhookSecret: null };
      writeRegistry(registry);
    });
    const api = http.createServer((_req, res) => res.end('{"ok":true,"result":{"username":"b"}}'));
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    process.env.JOTA_TELEGRAM_API = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    try {
      await runAsUser(an, () => assert.rejects(connectAlertBot('telegram', '42:renewed'), /another account/));
    } finally {
      api.closeAllConnections();
      api.close();
    }
    accounts.patchUser(an, () => ({ quotaMb: 1 }));
    fs.writeFileSync(path.join(own.path, 'big.bin'), Buffer.alloc(2 * 1024 * 1024));
    assert.equal((await call('POST', '/workspaces', { cookie, body: { name: 'more' } })).status, 507);
    assert.equal((await call('POST', '/notes', { cookie, body: { title: 'still fine' } })).status, 201);
  });

  test('the account log says who did what, never a secret', async () => {
    const bossId = await account('boss', { role: 'admin' });
    const boss = cookieFor(bossId);
    const made = await call('POST', '/users', { cookie: boss, body: { username: 'an' } });
    await signIn('an', 'wrong password here');
    await signIn('MyPassw0rd-typed-here');
    await signIn('boss');
    await call('PATCH', `/users/${made.body.account.id}`, { cookie: boss, body: { disabled: true } });
    await call('DELETE', `/users/${made.body.account.id}`, { cookie: boss });
    const file = path.join(home, 'logs', 'accounts.log');
    const log = fs.readFileSync(file, 'utf8');
    for (const line of [/ an \(user\) added by boss$/m, / failed sign-in as an from 127/, / failed sign-in with an unknown username from /, / boss signed in from /, / an: disabled by boss$/m, / an deleted by boss$/m]) assert.match(log, line);
    for (const secret of [made.body.temporaryPassword, PASSWORD, 'wrong password', 'MyPassw0rd', 'scrypt']) assert.ok(!log.includes(secret));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    for (let i = 0; i < 40; i++) await signIn('an', 'x');
    assert.equal(fs.readFileSync(file, 'utf8').match(/too many attempts/g)!.length, 1);
  });

  test('users.json that can’t be read never reopens setup', async () => {
    await account('an');
    fs.writeFileSync(path.join(home, 'users.json'), '{oops');
    assert.throws(() => prepareFirstRun(() => {}));
    assert.equal((await call('GET', '/auth/status')).status, 500);
    writeUsers([]);
    assert.deepEqual(readUsers(), []);
  });
});
