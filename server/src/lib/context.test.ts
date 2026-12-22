// Milestone 50: every request and job knows whose it is and which workspace
// it's about.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { createApp } from '../index.js';
import { createNote, listNotes } from '../services/notes.js';
import { addWorkspace, getActiveWorkspace, openWorkspace, workspacesInUse } from '../services/workspaces.js';
import { currentContext, runAsUser, runInWorkspace, runWithCommitClient } from './context.js';
import { getJotaHome, getServerHome } from './jotaHome.js';
import { forEachUser, listActiveUserIds } from './users.js';
import { commitChange } from './vaultGit.js';
import { getRegistryPath, readRegistry } from './workspaces.js';

const AN = 'u_annn00000001';
const BINH = 'u_binh00000002';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-context-'));
const saved = { JOTA_HOME: process.env.JOTA_HOME, JOTA_MODE: process.env.JOTA_MODE };
let home = '';
let n = 0;

beforeEach(() => {
  home = path.join(scratch, `home${++n}`);
  fs.mkdirSync(home);
  process.env.JOTA_HOME = home;
  delete process.env.JOTA_MODE;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const newWorkspace = (name: string) => addWorkspace({ path: path.join(home, 'vaults', name), name });

function serverMode(users: unknown[] = [{ id: AN }, { id: BINH }]): void {
  process.env.JOTA_MODE = 'server';
  fs.writeFileSync(path.join(home, 'users.json'), JSON.stringify({ users }));
}

async function withServer(options: Parameters<typeof createApp>[0], fn: (url: string) => Promise<void>): Promise<void> {
  const server: Server = createApp(options).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

describe('user context', () => {
  test('local mode needs no context and keeps the same folder', () => {
    assert.equal(getJotaHome(), home);
    assert.equal(getRegistryPath(), path.join(home, 'config.json'));
    assert.deepEqual(listActiveUserIds(), [null]);
  });

  test('server mode refuses to read settings without a user', () => {
    serverMode();
    assert.throws(() => getJotaHome(), /no user/);
    assert.throws(() => readRegistry(), /no user/);
    assert.throws(() => getActiveWorkspace(), /no user/);
    assert.equal(getServerHome(), home, "the server's own files need no user");
    assert.equal(runAsUser(AN, () => getJotaHome()), path.join(home, 'users', AN));
  });

  test('only a plain account id is accepted', () => {
    for (const bad of ['', '..', '../u_annn00000001', 'u_a/b00000000', 'U_ANNN00000001']) assert.throws(() => runAsUser(bad, () => 0), /invalid user id/, bad);
  });

  test('a disabled or malformed account is not active', () => {
    serverMode([{ id: AN }, { id: BINH, disabled: true }, { id: '../x' }, {}, { id: 'u_odd000000003', disabled: 'no' }]);
    assert.deepEqual(listActiveUserIds(), [AN]);
    fs.rmSync(path.join(home, 'users.json'));
    assert.deepEqual(listActiveUserIds(), []);
  });

  test('interleaved work keeps its own user, workspace and assistant', async () => {
    serverMode();
    const work = (user: string, name: string, client: string) =>
      runAsUser(user, async () => {
        const first = newWorkspace(`${name}-1`);
        await sleep(5);
        const second = newWorkspace(`${name}-2`);
        await runInWorkspace(first.id, async () => {
          for (let i = 0; i < 4; i++) {
            await sleep(3);
            assert.equal(getActiveWorkspace()?.id, first.id);
            await runWithCommitClient(client, async () => {
              await sleep(3);
              fs.writeFileSync(path.join(first.path, `f${i}.md`), name);
              commitChange(first.path, { origin: 'mcp:test', message: `write ${i}`, paths: [`f${i}.md`] });
            });
            assert.equal(currentContext().commitClient, null);
          }
        });
        assert.equal(getActiveWorkspace()?.id, second.id);
        assert.deepEqual(readRegistry().workspaces.map((w) => w.name), [`${name}-1`, `${name}-2`]);
        const log = execFileSync('git', ['log', '--format=%(trailers:key=Jota-Client,valueonly)', '--grep=mcp:test'], { cwd: first.path, encoding: 'utf8' });
        assert.deepEqual([...new Set(log.split('\n').filter(Boolean))], [client]);
      });
    await Promise.all([work(AN, 'an', 'claude-code'), work(BINH, 'binh', 'codex')]);
    assert.equal(fs.existsSync(path.join(home, 'config.json')), false, 'nothing went to the shared folder');
  });

  test('a new user context drops the caller’s workspace', () => {
    runAsUser(AN, () => runAsUser(AN, () => assert.equal(currentContext().workspaceId, null)), 'w1');
  });
});

describe('background jobs', () => {
  test('run once per account, and one broken config stops nobody else', async () => {
    serverMode();
    runAsUser(BINH, () => newWorkspace('binh'));
    fs.mkdirSync(path.join(home, 'users', AN), { recursive: true });
    fs.writeFileSync(path.join(home, 'users', AN, 'config.json'), '{broken');
    const seen: string[] = [];
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args) => void errors.push(args);
    try {
      await forEachUser('job', undefined, async () => {
        await sleep(2);
        seen.push(`${currentContext().userId}:${getActiveWorkspace()?.name}`);
      });
    } finally {
      console.error = original;
    }
    assert.deepEqual(seen, [`${BINH}:binh`]);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0][0]), new RegExp(`job.*${AN}`));
  });
});

describe('requests', () => {
  test('two windows work in different workspaces at once', async () => {
    const a = newWorkspace('a');
    const b = newWorkspace('b'); // opened last
    await withServer({}, async (url) => {
      const post = (id: string | null, title: string) =>
        fetch(`${url}/notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(id ? { 'X-Jota-Workspace': id } : {}) },
          body: JSON.stringify({ title }),
        }).then((r) => assert.equal(r.status, 201));
      await Promise.all([post(a.id, 'one'), post(b.id, 'two'), post(a.id, 'three'), post(null, 'four')]);
      const names = async (id: string) =>
        ((await (await fetch(`${url}/notes`, { headers: { 'X-Jota-Workspace': id } })).json()) as { notes: { title: string }[] }).notes.map((x) => x.title).sort();
      assert.deepEqual(await names(a.id), ['one', 'three']);
      assert.deepEqual(await names(b.id), ['four', 'two'], 'no header means the workspace opened last');
      assert.equal(readRegistry().activeWorkspaceId, b.id, 'using a workspace is not opening it');
      assert.deepEqual(workspacesInUse().map((w) => w.id).sort(), [a.id, b.id].sort());
      assert.deepEqual(workspacesInUse(undefined, Date.now() + 3_600_000).map((w) => w.id), [b.id]);
    });
  });

  test('uploads and image links go to the window’s workspace', async () => {
    const a = newWorkspace('a');
    const b = newWorkspace('b');
    await withServer({}, async (url) => {
      const upload = async (id: string, content: string) => {
        const form = new FormData();
        form.append('file', new Blob([content.repeat(400_000)]), 'pic.png');
        const res = await fetch(`${url}/attachments/notes`, { method: 'POST', headers: { 'X-Jota-Workspace': id }, body: form });
        assert.equal(res.status, 201);
      };
      await Promise.all([upload(a.id, 'a'), upload(b.id, 'b')]);
      for (const [ws, letter] of [[a, 'a'], [b, 'b']] as const) {
        assert.equal(fs.readFileSync(path.join(ws.path, 'attachments/notes/pic.png'), 'utf8')[0], letter);
        const served = await fetch(`${url}/attachments/notes/pic.png?workspace=${ws.id}`);
        assert.equal((await served.text())[0], letter);
      }
      // Only reads take it from the URL.
      const res = await fetch(`${url}/notes?workspace=${a.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"x"}' });
      assert.equal(res.status, 201);
      assert.equal(listNotes(b.path).length, 1);
    });
  });

  test('a workspace not in the list is a 404 the client can recover from', async () => {
    newWorkspace('a');
    await withServer({}, async (url) => {
      const res = await fetch(`${url}/notes`, { headers: { 'X-Jota-Workspace': 'gone' } });
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { code?: string }).code, 'unknown-workspace');
      assert.equal((await fetch(`${url}/preferences/theme`, { headers: { 'X-Jota-Workspace': 'gone' } })).status, 200);
    });
  });

  test('server mode refuses everyone until sign-in exists', async () => {
    serverMode();
    await withServer({}, async (url) => {
      for (const route of ['/workspaces', '/notes', '/preferences/theme', '/system/info', '/fs/dirs', '/alerts/bot']) {
        assert.equal((await fetch(url + route)).status, 401, route);
      }
      assert.equal((await fetch(`${url}/health`)).status, 200);
    });
  });

  test('one account can’t reach another’s workspace', async () => {
    serverMode();
    const an = runAsUser(AN, () => newWorkspace('an'));
    const binh = runAsUser(BINH, () => newWorkspace('binh'));
    runAsUser(AN, () => createNote(an.path, { title: 'secret' }));
    await withServer({ identifyUser: (req) => req.get('X-Test-User') ?? null }, async (url) => {
      const get = (route: string, user: string, ws?: string) =>
        fetch(url + route, { headers: { 'X-Test-User': user, ...(ws ? { 'X-Jota-Workspace': ws } : {}) } });
      assert.equal((await get('/notes', AN, an.id)).status, 200);
      for (const route of ['/notes', '/projects', '/today', '/vault/head', `/workspaces/active`]) assert.equal((await get(route, BINH, an.id)).status, 404, route);
      assert.equal((await get(`/notes?workspace=${an.id}`, BINH)).status, 404);
      const list = (await (await get('/workspaces', BINH)).json()) as { workspaces: { id: string }[] };
      assert.deepEqual(list.workspaces.map((w) => w.id), [binh.id]);
      const open = await fetch(`${url}/workspaces/${an.id}/open`, { method: 'POST', headers: { 'X-Test-User': BINH } });
      assert.equal(open.status, 404);
    });
    assert.throws(() => runAsUser(BINH, () => openWorkspace(an.id)), /no workspace/);
  });
});
