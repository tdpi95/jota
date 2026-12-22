// Milestone 42: alerts from the server, through a Telegram or Zalo bot.
// Runs against a fake bot API (JOTA_TELEGRAM_API / JOTA_ZALO_API).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test as nodeTest } from 'node:test';

import { redactToken, renderTelegram, splitForZalo } from '../lib/alerts/bots.js';
import { getAlertTimeZone, zonedNow } from '../lib/alerts/clock.js';
import { readAlertStore } from '../lib/alerts/store.js';
import { runAsUser } from '../lib/context.js';
import { commitChange } from '../lib/vaultGit.js';
import { ensureGitRepo, readRegistry, writeRegistry } from '../lib/workspaces.js';
import {
  acceptTelegramWebhook,
  connectAlertBot,
  handleTelegramUpdate,
  handleZaloUpdate,
  resetAlertBotState,
  restartReceiver,
  setTelegramMode,
} from './alertBot.js';
import {
  completeAlert,
  flushOutbox,
  getAlert,
  listAlertFeed,
  raiseSyncConflictAlert,
  runAlertTick,
  snoozeAlert,
  startAlertScheduler,
} from './alerts.js';
import { runAutoSync } from './autoSync.js';
import { setRemote } from './sync.js';
import { getJournalEntry, putJournalEntry } from './journal.js';
import { getProject, createProject } from './projects.js';
import { createTask, updateTask } from './tasks.js';
import { getInbox } from './inbox.js';
import { addWorkspace } from './workspaces.js';

const TOKEN = '123456:SECRET-token_abc';
/** These tests run in server mode, so each runs as an account (milestone
 * 50); its own folder is scratch too, for calls that take no `homeDir`. */
const USER = 'u_alerttest1';
function test(name: string, fn: () => unknown): void {
  void nodeTest(name, () => runAsUser(USER, fn) as Promise<void>);
}
const FILE_BYTES = Buffer.from('fake image bytes');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-alerts-'));

// --- Fake bot API ---

interface Call {
  token: string;
  method: string;
  body: Record<string, unknown>;
}
let calls: Call[] = [];
let updatesQueue: unknown[][] = [];
let messageId = 100;
let fakeUrl = '';
let fake: http.Server;

function callsTo(method: string): Call[] {
  return calls.filter((c) => c.method === method);
}

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const download = req.url?.match(/^\/file\/bot([^/]+)\/(.+)$/);
      if (download) {
        calls.push({ token: decodeURIComponent(download[1]), method: 'file', body: { path: download[2] } });
        res.writeHead(decodeURIComponent(download[1]) === TOKEN ? 200 : 401, { 'Content-Type': 'application/octet-stream' });
        return res.end(FILE_BYTES);
      }
      const match = req.url?.match(/^\/bot([^/]+)\/(\w+)$/);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const reply = (result: unknown, status = 200, ok = true) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(ok ? { ok, result } : { ok, error_code: status, description: String(result) }));
      };
      if (!match) return reply('not found', 404, false);
      const [, token, method] = match;
      calls.push({ token: decodeURIComponent(token), method, body });
      if (decodeURIComponent(token) !== TOKEN) return reply('Unauthorized', 401, false);
      switch (method) {
        case 'getMe':
          return reply({ id: 1, username: 'jota_test_bot', account_name: 'Bot Jota' });
        case 'sendMessage':
          return reply({ message_id: messageId++, date: 0 });
        case 'getFile':
          return reply({ file_id: body.file_id, file_path: body.file_id === 'doc1' ? 'documents/file_7.pdf' : 'photos/file_3.jpg' });
        case 'getUpdates': {
          const next = updatesQueue.shift() ?? [];
          return setTimeout(() => reply(next), 30);
        }
        default:
          return reply(true);
      }
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});

after(() => {
  fake.close();
  fs.rmSync(scratch, { recursive: true, force: true });
});

const savedEnv = { ...process.env };
beforeEach(() => {
  calls = [];
  updatesQueue = [];
  resetAlertBotState();
  process.env.JOTA_TELEGRAM_API = fakeUrl;
  process.env.JOTA_ZALO_API = fakeUrl;
  process.env.JOTA_MODE = 'server';
  process.env.JOTA_HOME = path.join(scratch, 'server');
  process.env.JOTA_WORKSPACES_ROOT = path.join(scratch, 'root');
  fs.mkdirSync(process.env.JOTA_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.JOTA_HOME, 'users.json'), JSON.stringify({ users: [{ id: USER, username: 'alerts' }] }));
  delete process.env.JOTA_PUBLIC_URL;
});
afterEach(() => {
  resetAlertBotState();
  for (const key of ['JOTA_TELEGRAM_API', 'JOTA_ZALO_API', 'JOTA_MODE', 'JOTA_HOME', 'JOTA_WORKSPACES_ROOT', 'JOTA_PUBLIC_URL', 'TZ']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

// --- Fixtures ---

let counter = 0;
interface Fixture {
  home: string;
  ws: string;
  wsId: string;
  slug: string;
}

/** A fresh home + workspace, alerts in Asia/Ho_Chi_Minh (UTC+7), journal
 * reminder off unless asked for. */
function setup(opts: { reminderTime?: string | null; zone?: string } = {}): Fixture {
  counter += 1;
  const home = path.join(scratch, `home${counter}`);
  const ws = path.join(scratch, 'root', 'alerts', `WS ${counter}`);
  fs.mkdirSync(home, { recursive: true });
  const entry = addWorkspace({ ...(process.env.JOTA_MODE === 'local' ? { path: ws } : {}), name: `WS ${counter}` }, home);
  const registry = readRegistry(home);
  registry.timeZone = opts.zone ?? 'Asia/Ho_Chi_Minh';
  registry.workspaces[0].reminderTime = opts.reminderTime === undefined ? null : opts.reminderTime;
  writeRegistry(registry, home);
  const project = createProject(ws, { name: 'Errands' });
  return { home, ws, wsId: entry.id, slug: project.slug };
}

function pairTelegram(f: Fixture, chatId = '777'): void {
  const registry = readRegistry(f.home);
  registry.alertBot = {
    channel: 'telegram',
    token: TOKEN,
    botName: 'jota_test_bot',
    chatId,
    pairingCode: null,
    pairingExpiresAt: null,
    telegramMode: 'polling',
    webhookSecret: null,
  };
  writeRegistry(registry, f.home);
}

function taskWithReminder(f: Fixture, text: string, remind: string) {
  const task = createTask(f.ws, f.slug, { text });
  updateTask(f.ws, f.slug, task.id, { remind });
  return task;
}

function taskById(f: Fixture, id: string) {
  return getProject(f.ws, f.slug).tasks.find((t) => t.id === id)!;
}

const DEAD_API = 'http://127.0.0.1:9'; // discard port: connection refused

// --- Tests ---

describe('clock', () => {
  test('server mode reads the saved zone; local mode follows the OS', () => {
    const f = setup({ zone: 'Asia/Ho_Chi_Minh' });
    assert.equal(getAlertTimeZone(f.home), 'Asia/Ho_Chi_Minh');
    assert.deepEqual(zonedNow('Asia/Ho_Chi_Minh', new Date('2026-12-19T17:30:00Z')), {
      date: '2026-12-20',
      time: '00:30',
      dateTime: '2026-12-20T00:30',
    });
    process.env.JOTA_MODE = 'local';
    assert.equal(getAlertTimeZone(f.home), Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('task reminders', () => {
  test('fires at the right local time with the server in UTC, once, with buttons', async () => {
    const f = setup();
    pairTelegram(f);
    const task = taskWithReminder(f, 'Call the bank', '2026-12-19T09:00');

    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T01:59:00Z'))).length, 0, '08:59 in Hanoi: not yet');
    const fired = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
    assert.equal(fired.length, 1);
    assert.equal(taskById(f, task.id).remind, null, 'the one-shot token is gone');

    const sent = callsTo('sendMessage');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.chat_id, '777');
    assert.match(String(sent[0].body.text), /Call the bank/);
    const keyboard = (sent[0].body.reply_markup as { inline_keyboard: Array<Array<{ callback_data?: string }>> }).inline_keyboard[0];
    assert.deepEqual(
      keyboard.map((b) => b.callback_data),
      [`s:${fired[0].id}`, `d:${fired[0].id}`],
      'Snooze + Done; the localhost Open link goes in the text, not a button',
    );
    assert.match(String(sent[0].body.text), new RegExp(`/a/${fired[0].id}`));

    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T02:01:00Z'))).length, 0, 'does not fire again');
  });

  test('more than 3 in one tick become one summary', async () => {
    const f = setup();
    pairTelegram(f);
    for (const n of [1, 2, 3, 4, 5]) taskWithReminder(f, `Task ${n}`, '2026-12-19T08:00');
    const fired = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
    assert.equal(fired.length, 1);
    assert.equal(fired[0].kind, 'tasks');
    assert.equal(callsTo('sendMessage').length, 1);
    assert.match(String(callsTo('sendMessage')[0].body.text), /5 task reminders/);
  });

  test('Snooze from the Telegram button moves @remind ten minutes on; another chat is ignored', async () => {
    const f = setup();
    pairTelegram(f);
    const task = taskWithReminder(f, 'Stretch', '2026-12-19T09:00');
    const [alert] = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));

    await handleTelegramUpdate({ update_id: 1, callback_query: { id: 'q1', data: `s:${alert.id}`, message: { chat: { id: 999 } } } }, f.home);
    assert.equal(taskById(f, task.id).remind, null, 'a stranger pressing the button changes nothing');
    assert.equal(callsTo('answerCallbackQuery').length, 0);

    await handleTelegramUpdate({ update_id: 2, callback_query: { id: 'q2', data: `s:${alert.id}`, message: { chat: { id: 777 } } } }, f.home);
    const remind = taskById(f, task.id).remind!;
    const expected = zonedNow('Asia/Ho_Chi_Minh', new Date(Date.now() + 10 * 60_000)).dateTime;
    assert.ok(remind === expected || remind < expected, `remind ${remind} ≈ ${expected}`);
    assert.match(String(callsTo('answerCallbackQuery')[0].body.text), /Snoozed until \d\d:\d\d/);
    assert.equal(callsTo('editMessageReplyMarkup').length >= 1, true, 'the used buttons are taken off');

    await handleTelegramUpdate({ update_id: 2, callback_query: { id: 'q2', data: `s:${alert.id}`, message: { chat: { id: 777 } } } }, f.home);
    assert.equal(callsTo('answerCallbackQuery').length, 1, 'the same update twice acts once');
  });

  test('Done marks the task done; the alert bar shares the same service', async () => {
    const f = setup();
    pairTelegram(f);
    const task = taskWithReminder(f, 'Pay rent', '2026-12-19T09:00');
    const [alert] = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
    assert.equal(getAlert(alert.id, f.home).canDone, true);
    await completeAlert(alert.id, f.home);
    assert.equal(taskById(f, task.id).status, 'done');
    const view = getAlert(alert.id, f.home);
    assert.equal(view.canDone, false);
    assert.equal(view.resolved?.action, 'done');
    assert.equal(view.targetPath, `/projects/${f.slug}?task=${task.id}`);
  });

  test('alerts off for a workspace: shown in-app once, the vault untouched', async () => {
    const f = setup();
    pairTelegram(f);
    const registry = readRegistry(f.home);
    registry.workspaces[0].alertsEnabled = false;
    writeRegistry(registry, f.home);
    const task = taskWithReminder(f, 'Water plants', '2026-12-19T09:00');

    const fired = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
    assert.equal(fired.length, 1);
    assert.equal(fired[0].delivery, 'in-app');
    assert.equal(callsTo('sendMessage').length, 0, 'not sent to the bot');
    assert.equal(taskById(f, task.id).remind, '2026-12-19T09:00', 'left for the server to consume');
    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T02:01:00Z'))).length, 0, 'shown once');
    assert.equal(listAlertFeed('0', f.home).alerts[0].inApp, true);
  });

  test('local mode defaults alerts off for a workspace with sync configured', async () => {
    process.env.JOTA_MODE = 'local';
    const f = setup();
    const registry = readRegistry(f.home);
    registry.workspaces[0].sync = { provider: 'git-remote', remoteUrl: 'git@example.com:me/vault.git', lastSyncedAt: null } as never;
    writeRegistry(registry, f.home);
    const { getWorkspaceAlertSettings } = await import('./alerts.js');
    assert.deepEqual(getWorkspaceAlertSettings(f.home), { enabled: false, isDefault: true, syncConfigured: true });
  });
});

describe('journal reminder', () => {
  test('fires once at reminderTime in the alert zone, skipped when today has a body', async () => {
    const f = setup({ reminderTime: '20:00' });
    pairTelegram(f);
    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T12:59:00Z'))).length, 0, '19:59 local');
    const [alert] = await runAlertTick(f.home, new Date('2026-12-19T13:00:00Z'));
    assert.equal(alert.kind, 'journal');
    assert.equal(alert.date, '2026-12-19');
    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T13:05:00Z'))).length, 0, 'once a day');

    putJournalEntry(f.ws, '2026', '2026-12-20', { body: 'Wrote early today.' });
    assert.equal((await runAlertTick(f.home, new Date('2026-12-20T13:00:00Z'))).length, 0, 'already journaled');
    assert.equal(getJournalEntry(f.ws, '2026', '2026-12-20').body.trim(), 'Wrote early today.');
  });

  test('Snooze brings it back in ten minutes if still empty', async () => {
    const f = setup({ reminderTime: '20:00' });
    pairTelegram(f);
    const [alert] = await runAlertTick(f.home, new Date('2026-12-19T13:00:00Z'));
    const snoozed = await snoozeAlert(alert.id, f.home, new Date('2026-12-19T13:00:00Z'));
    assert.equal(snoozed.until, '20:10');
    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T13:09:00Z'))).length, 0);
    assert.equal((await runAlertTick(f.home, new Date('2026-12-19T13:10:00Z'))).length, 1);
  });
});

describe('offline outbox', () => {
  test('queues while the bot is unreachable, then sends one summary, dropping what no longer matters', async () => {
    const f = setup();
    pairTelegram(f);
    const a = taskWithReminder(f, 'First', '2026-12-19T09:00');
    taskWithReminder(f, 'Second', '2026-12-19T09:05');
    const c = taskWithReminder(f, 'Third', '2026-12-19T09:10');

    process.env.JOTA_TELEGRAM_API = DEAD_API;
    const logged: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => logged.push(args.join(' '));
    try {
      await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
      await runAlertTick(f.home, new Date('2026-12-19T02:05:00Z'));
      await runAlertTick(f.home, new Date('2026-12-19T02:10:00Z'));
    } finally {
      console.error = origError;
    }
    const store = readAlertStore(f.home);
    assert.equal(store.outbox.ids.length, 3);
    assert.ok(listAlertFeed('0', f.home).alerts.every((x) => x.inApp), 'the open window shows them meanwhile');
    assert.ok(logged.length > 0 && logged.every((line) => !line.includes(TOKEN)), 'the token never reaches the log');

    updateTask(f.ws, f.slug, c.id, { status: 'done' }); // no longer matters
    process.env.JOTA_TELEGRAM_API = fakeUrl;
    await flushOutbox(f.home, new Date('2026-12-19T03:00:00Z'));
    const sent = callsTo('sendMessage');
    assert.equal(sent.length, 1, 'one message on reconnect');
    assert.match(String(sent[0].body.text), /While you were offline/);
    assert.match(String(sent[0].body.text), /First/);
    assert.doesNotMatch(String(sent[0].body.text), /Third/);
    const after = readAlertStore(f.home);
    assert.equal(after.outbox.ids.length, 0);
    assert.equal(after.alerts.find((x) => x.tasks?.[0].taskId === c.id)?.delivery, 'dropped');
    assert.equal(after.alerts.find((x) => x.tasks?.[0].taskId === a.id)?.delivery, 'bot');
  });
});

describe('sync conflicts', () => {
  test('a real auto-sync conflict reaches the bot through the run hook', async () => {
    process.env.JOTA_MODE = 'local'; // a server refuses a folder as the remote
    const f = setup();
    pairTelegram(f);
    const registry = readRegistry(f.home);
    registry.workspaces[0].alertsEnabled = true;
    writeRegistry(registry, f.home);
    const write = (dir: string, rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text, 'utf8');
      commitChange(dir, { origin: 'api', message: `edit ${rel}`, paths: [rel] });
    };
    const remote = path.join(scratch, `remote${counter}.git`);
    execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
    write(f.ws, 'notes/shared.md', 'one\n');
    setRemote(remote, f.home);
    execFileSync('git', ['push', '-u', 'origin', 'HEAD'], { cwd: f.ws, stdio: 'ignore' });
    const other = path.join(scratch, `other${counter}`);
    execFileSync('git', ['clone', remote, other], { stdio: 'ignore' });
    ensureGitRepo(other);
    write(other, 'notes/shared.md', 'theirs\n');
    execFileSync('git', ['push', 'origin', 'HEAD'], { cwd: other, stdio: 'ignore' });
    write(f.ws, 'notes/shared.md', 'mine\n');

    const stop = startAlertScheduler(f.home);
    try {
      const run = await runAutoSync(f.home);
      assert.deepEqual(run?.newConflicts, ['notes/shared.md']);
      for (let i = 0; i < 40 && callsTo('sendMessage').length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    } finally {
      stop();
    }
    assert.match(String(callsTo('sendMessage')[0]?.body.text), /Sync conflict[\s\S]*notes\/shared\.md changed on both/);
  });

  test('a run with new conflicts raises one alert', async () => {
    const f = setup();
    pairTelegram(f);
    const ws = readRegistry(f.home).workspaces[0];
    const alert = await raiseSyncConflictAlert(ws, ['projects/errands.md'], f.home);
    assert.equal(alert?.kind, 'sync-conflict');
    assert.match(String(callsTo('sendMessage')[0].body.text), /projects\/errands\.md changed on both/);
  });
});

describe('pairing', () => {
  test('Telegram: a wrong code or another chat is ignored; /start <code> pairs', async () => {
    const f = setup();
    const status = await connectAlertBot('telegram', TOKEN, f.home);
    assert.equal(status.botName, 'jota_test_bot');
    const code = status.pairing!.code;
    assert.equal(status.pairing!.link, `https://t.me/jota_test_bot?start=${code}`);
    assert.equal(JSON.stringify(status).includes(TOKEN), false, 'the token never goes back to the browser');

    const wrong = code === '000000' ? '111111' : '000000';
    await handleTelegramUpdate({ update_id: 10, message: { chat: { id: 555 }, text: wrong } }, f.home);
    assert.equal(readRegistry(f.home).alertBot?.chatId, null);
    await handleTelegramUpdate({ update_id: 11, message: { chat: { id: 555 }, text: `/start ${code}` } }, f.home);
    assert.equal(readRegistry(f.home).alertBot?.chatId, '555');
    assert.match(String(callsTo('sendMessage').at(-1)?.body.text), /Paired with jota/);

    await handleTelegramUpdate({ update_id: 12, message: { chat: { id: 666 }, text: code } }, f.home);
    assert.equal(readRegistry(f.home).alertBot?.chatId, '555', 'a later chat with the old code does not take over');
  });

  test('a bad token is refused and never echoed', async () => {
    const f = setup();
    await assert.rejects(connectAlertBot('telegram', '999:nope', f.home), (err: Error) => {
      assert.match(err.message, /refused this token/);
      return !err.message.includes('999:nope');
    });
    assert.equal(readRegistry(f.home).alertBot, undefined);
  });

  test('Zalo: polls until paired, then stops polling', async () => {
    const f = setup();
    const status = await connectAlertBot('zalo', TOKEN, f.home);
    const code = status.pairing!.code;
    updatesQueue.push([]);
    updatesQueue.push([{ event_name: 'message.text.received', message: { chat: { id: 'zchat1' }, text: code } }] as never);
    for (let i = 0; i < 60 && !readRegistry(f.home).alertBot?.chatId; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(readRegistry(f.home).alertBot?.chatId, 'zchat1');
    const polls = callsTo('getUpdates').length;
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(callsTo('getUpdates').length, polls, 'no more polling after pairing');

    await handleZaloUpdate({ event_name: 'message.text.received', message: { chat: { id: 'other' }, text: code } }, f.home);
    assert.equal(readRegistry(f.home).alertBot?.chatId, 'zchat1');
  });

  test('Zalo alerts: markdown, no buttons, the link in the text, split above 2000 chars', async () => {
    const f = setup();
    const registry = readRegistry(f.home);
    registry.alertBot = { channel: 'zalo', token: TOKEN, botName: 'Bot Jota', chatId: 'z1', pairingCode: null, pairingExpiresAt: null, telegramMode: 'polling', webhookSecret: null };
    writeRegistry(registry, f.home);
    taskWithReminder(f, 'Buy *milk*', '2026-12-19T09:00');
    const [alert] = await runAlertTick(f.home, new Date('2026-12-19T02:00:00Z'));
    const sent = callsTo('sendMessage')[0].body;
    assert.equal(sent.parse_mode, 'markdown');
    assert.equal(sent.reply_markup, undefined);
    assert.match(String(sent.text), /^\*\*Buy \\\*milk\\\*\*\*/);
    assert.match(String(sent.text), new RegExp(`/a/${alert.id}$`));

    const long = Array.from({ length: 60 }, (_, i) => `line ${i} `.padEnd(60, 'x')).join('\n');
    const parts = splitForZalo(long);
    assert.ok(parts.length > 1 && parts.every((p) => p.length <= 2000));
    assert.equal(parts.join('\n'), long);
  });
});

describe('Telegram webhook', () => {
  test('switching modes calls setWebhook/deleteWebhook; a wrong secret gets 403', async () => {
    const f = setup();
    pairTelegram(f);
    await assert.rejects(setTelegramMode('webhook', f.home), /JOTA_PUBLIC_URL/);

    process.env.JOTA_PUBLIC_URL = 'https://jota.example.com/';
    // A press handled by polling before the switch is confirmed, not redelivered.
    updatesQueue.push([{ update_id: 40, message: { chat: { id: 1 }, text: 'hi' } }]);
    await setTelegramMode('webhook', f.home);
    const set = callsTo('setWebhook')[0].body;
    assert.equal(set.url, `https://jota.example.com/bot/telegram/${USER}`);
    const secret = readRegistry(f.home).alertBot!.webhookSecret!;
    assert.equal(set.secret_token, secret);
    assert.equal(callsTo('getUpdates').at(-1)?.body.offset, 41);

    assert.equal(acceptTelegramWebhook('wrong', {}, f.home), 403);
    assert.equal(acceptTelegramWebhook(undefined, {}, f.home), 403);
    assert.equal(acceptTelegramWebhook(secret, { update_id: 41 }, f.home), 200);

    await setTelegramMode('polling', f.home);
    assert.equal(callsTo('deleteWebhook').at(-1)?.body.drop_pending_updates, false, 'pending presses are kept for polling');
    assert.equal(acceptTelegramWebhook(secret, {}, f.home), 403, 'the old secret stops working');
    restartReceiver(f.home);
  });

  test('POST /bot/telegram passes the local-request guard but checks the secret', async () => {
    const f = setup();
    pairTelegram(f);
    process.env.JOTA_PUBLIC_URL = 'https://jota.example.com';
    const serverHome = path.join(f.home, '.jota');
    process.env.JOTA_HOME = serverHome;
    fs.mkdirSync(path.join(serverHome, 'users', USER), { recursive: true });
    fs.copyFileSync(path.join(serverHome, 'config.json'), path.join(serverHome, 'users', USER, 'config.json'));
    fs.writeFileSync(path.join(serverHome, 'users.json'), JSON.stringify({ users: [{ id: USER, username: 'alerts' }, { id: 'u_disabled01', disabled: true }] }));
    {
      await setTelegramMode('webhook');
      const secret = readRegistry().alertBot!.webhookSecret!;
      const { createApp } = await import('../index.js');
      const server = createApp().listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', () => resolve()));
      const port = (server.address() as AddressInfo).port;
      const post = (headers: Record<string, string>, account = `/${USER}`) =>
        new Promise<number>((resolve, reject) => {
          const req = http.request(
            { host: '127.0.0.1', port, path: `/bot/telegram${account}`, method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'jota.example.com', ...headers } },
            (res) => {
              res.resume();
              resolve(res.statusCode!);
            },
          );
          req.on('error', reject);
          req.end(JSON.stringify({ update_id: 77 }));
        });
      try {
        assert.equal(await post({ 'X-Telegram-Bot-Api-Secret-Token': 'nope' }), 403);
        assert.equal(await post({ 'X-Telegram-Bot-Api-Secret-Token': secret }), 200);
        for (const other of ['', '/u_disabled01', '/u_nobody0001', '/..%2f..']) {
          assert.equal(await post({ 'X-Telegram-Bot-Api-Secret-Token': secret }, other), 403, other);
        }
      } finally {
        server.close();
      }
    }
  });
});

describe('rendering', () => {
  test('Telegram: HTML-escaped, Open becomes a button only for a public https link', () => {
    const local = renderTelegram({ title: 'a<b', lines: ['x & y'], link: 'http://localhost:4174/a/1', buttons: [{ text: 'Open', url: 'http://localhost:4174/a/1' }] });
    assert.equal(local.text, '<b>a&lt;b</b>\nx &amp; y\nhttp://localhost:4174/a/1');
    assert.equal(local.reply_markup, undefined);
    const pub = renderTelegram({ title: 't', lines: [], link: 'https://jota.example.com/a/1', buttons: [{ text: 'Open', url: 'https://jota.example.com/a/1' }] });
    assert.deepEqual(pub.reply_markup?.inline_keyboard, [[{ text: 'Open', url: 'https://jota.example.com/a/1' }]]);
    assert.equal(redactToken(`https://api/bot${TOKEN}/getMe failed`, TOKEN), 'https://api/bot<token>/getMe failed');
  });
});

describe('capture into the inbox (milestone 47)', () => {
  test('a message from the paired chat becomes an inbox task; other chats and commands are ignored', async () => {
    const f = setup();
    pairTelegram(f);
    await handleTelegramUpdate({ update_id: 900, message: { chat: { id: 555 }, text: 'not from the paired chat' } }, f.home);
    await handleTelegramUpdate({ update_id: 901, message: { chat: { id: 777 }, text: '/start' } }, f.home);
    assert.equal(getInbox(f.ws).count, 0);
    assert.equal(callsTo('sendMessage').length, 0, 'no reply to a stranger or a command');

    await handleTelegramUpdate(
      { update_id: 902, message: { chat: { id: 777 }, text: 'Buy a birthday gift for Mai\nShe likes tea\n\nunder 500k' } },
      f.home,
    );
    const inbox = getInbox(f.ws);
    assert.equal(inbox.count, 1);
    assert.equal(inbox.tasks[0].text, 'Buy a birthday gift for Mai');
    assert.equal(inbox.tasks[0].description, 'She likes tea\n\nunder 500k');
    assert.match(fs.readFileSync(path.join(f.ws, 'projects', 'inbox.md'), 'utf8'), /^name: Inbox$/m);
    const reply = callsTo('sendMessage').at(-1)!.body;
    assert.equal(reply.chat_id, '777');
    assert.equal(reply.text, 'Added to Inbox: Buy a birthday gift for Mai');
    const log = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: f.ws, encoding: 'utf8' }).trim();
    assert.match(log, /^\[telegram\] create_task t_\w+ \(inbox\)$/);

    // The same update delivered twice (polling, then webhook) captures once.
    await handleTelegramUpdate({ update_id: 902, message: { chat: { id: 777 }, text: 'Buy a birthday gift for Mai' } }, f.home);
    assert.equal(getInbox(f.ws).count, 1);
  });

  test('a photo is saved as a task attachment; a file is linked; a sticker gets a hint', async () => {
    const f = setup();
    pairTelegram(f);
    await handleTelegramUpdate(
      {
        update_id: 910,
        message: {
          chat: { id: 777 },
          caption: 'Receipt for the bike repair',
          photo: [
            { file_id: 'small', file_size: 10 },
            { file_id: 'big', file_size: 900 },
          ],
        },
      },
      f.home,
    );
    assert.equal(callsTo('getFile')[0].body.file_id, 'big', 'the largest size is downloaded');
    const photoTask = getInbox(f.ws).tasks[0];
    assert.equal(photoTask.text, 'Receipt for the bike repair');
    assert.equal(photoTask.description, '![file_3.jpg](<../attachments/tasks/file_3.jpg>)');
    assert.deepEqual(fs.readFileSync(path.join(f.ws, 'attachments', 'tasks', 'file_3.jpg')), FILE_BYTES);

    await handleTelegramUpdate(
      { update_id: 911, message: { chat: { id: 777 }, document: { file_id: 'doc1', file_name: 'Lease.pdf', mime_type: 'application/pdf' } } },
      f.home,
    );
    const fileTask = getInbox(f.ws).tasks[1];
    assert.equal(fileTask.text, 'File: Lease.pdf');
    assert.equal(fileTask.description, '[Lease.pdf](<../attachments/tasks/Lease.pdf>)');

    await handleTelegramUpdate({ update_id: 912, message: { chat: { id: 777 } } }, f.home);
    assert.equal(getInbox(f.ws).count, 2);
    assert.equal(callsTo('sendMessage').at(-1)!.body.text, 'Only text, photos and files go into the Inbox.');
    for (const c of calls) assert.equal(JSON.stringify(c.body).includes(TOKEN), false, 'the token is never in a message');
  });
});
