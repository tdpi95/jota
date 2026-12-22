import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { readRegistry } from '../lib/workspaces.js';
import { registerTools } from '../mcp/tools.js';
import { addCalendarFeed, getSchedule, listCalendarFeeds, refreshActiveFeeds, refreshDueFeeds, removeCalendarFeed } from './schedule.js';
import { getToday } from './today.js';
import { addWorkspace, listWorkspaces, removeWorkspace } from './workspaces.js';

// Milestone 49 (PLAN.md "Calendar feeds"), against a local feed server.

const ICS = fs.readFileSync(new URL('../lib/__fixtures__/work.ics', import.meta.url), 'utf8');
const SECRET = 'very-secret-path';
let server: http.Server;
let base: string;
let answer: { status: number; body: string } = { status: 200, body: ICS };
let hits = 0;
const savedTz = process.env.TZ;

before(async () => {
  process.env.TZ = 'Asia/Ho_Chi_Minh';
  server = http.createServer((_req, res) => {
    hits++;
    res.writeHead(answer.status, { 'Content-Type': 'text/calendar' }).end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${SECRET}`;
});
after(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
  server.closeAllConnections();
  server.close();
});

function setup() {
  answer = { status: 200, body: ICS };
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-cal-home-'));
  const ws = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jota-cal-ws-')), 'vault');
  const id = addWorkspace({ path: ws, name: 'Vault' }, homeDir).id;
  return { homeDir, ws, id };
}

test('adding a feed: named after itself, its link never comes back out', async () => {
  const { homeDir, ws, id } = setup();
  const feed = await addCalendarFeed({ url: `${base}/a.ics` }, homeDir);
  assert.equal(feed.name, 'Work, main');
  assert.ok(feed.fetchedAt);
  const schedule = getSchedule(ws, { from: '2026-03-11', homeDir });
  assert.match(schedule.timeZone, /^Asia\/(Ho_Chi_Minh|Saigon)$/); // Node reports either alias
  assert.deepEqual(schedule.events.map((e) => e.title), ['Offsite', 'Birthday', 'Doctor', 'Review, part 2', 'Late show']);
  for (const shown of [feed, listCalendarFeeds(homeDir), schedule, listWorkspaces(homeDir)]) {
    assert.equal(JSON.stringify(shown).includes(SECRET), false);
  }
  await assert.rejects(addCalendarFeed({ url: `${base}/a.ics` }, homeDir), /already added/);

  removeCalendarFeed(feed.id, homeDir);
  assert.deepEqual(getSchedule(ws, { from: '2026-03-11', homeDir }).calendars, []);
  assert.deepEqual(fs.readdirSync(path.join(ws, '.jota', 'cache', 'calendar')), []);
  await addCalendarFeed({ url: `${base}/a.ics`, name: 'Mine' }, homeDir);
  removeWorkspace(id, homeDir);
  assert.equal(JSON.stringify(readRegistry(homeDir)).includes(SECRET), false, 'gone with the workspace');
});

test('a bad link is refused, saved nowhere and not echoed', async () => {
  const { homeDir } = setup();
  const refused = async (url: unknown, reason: RegExp) =>
    assert.rejects(addCalendarFeed({ url }, homeDir), (err: Error) => reason.test(err.message) && !err.message.includes(SECRET));
  await refused(`file:///${SECRET}`, /iCal link/);
  await refused(SECRET, /iCal link/);
  await refused(`http://127.0.0.1:1/${SECRET}`, /could not reach/);
  answer = { status: 404, body: '' };
  await refused(`${base}/x`, /answered 404/);
  answer = { status: 200, body: '<html>Sign in</html>' };
  await refused(`${base}/x`, /not an iCal calendar/);
  assert.deepEqual(listCalendarFeeds(homeDir), []);
});

test('a failed refresh keeps the events; feeds refresh every 15 minutes', async () => {
  const { homeDir, ws } = setup();
  await addCalendarFeed({ url: `${base}/b.ics` }, homeDir);
  answer = { status: 500, body: '' };
  const [failed] = await refreshActiveFeeds(homeDir);
  assert.match(failed.error ?? '', /answered 500/);
  assert.ok(failed.fetchedAt);
  assert.equal(getSchedule(ws, { from: '2026-03-11', homeDir }).events.length, 5);

  answer = { status: 200, body: ICS.replace('Late show', 'Early night') };
  const before = hits;
  await refreshDueFeeds(homeDir);
  assert.equal(hits, before, 'tried a moment ago');
  await refreshDueFeeds(homeDir, Date.now() + 15 * 60_000);
  assert.equal(hits, before + 1);
  const schedule = getSchedule(ws, { from: '2026-03-11', homeDir });
  assert.equal(schedule.events.at(-1)?.title, 'Early night');
  assert.equal(schedule.calendars[0].error, null);
});

test('get_today and get_schedule show events to assistants, private ones as Busy', async () => {
  const { homeDir, ws } = setup();
  await addCalendarFeed({ url: `${base}/c.ics` }, homeDir);
  const mcp = new McpServer({ name: 'jota-test', version: '0.0.0' });
  registerTools(mcp, { path: ws, id: null }, { homeDir, scope: 'read' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'Claude Code', version: '1.0.0' });
  await Promise.all([client.connect(a), mcp.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const [first] = result.content;
    assert.ok(first?.type === 'text');
    return { text: first.text, isError: result.isError === true };
  };

  const day = await call('get_today', { date: '2026-03-11' });
  assert.deepEqual(JSON.parse(day.text).events.map((e: { title: string }) => e.title), ['Offsite', 'Birthday', 'Busy', 'Review, part 2', 'Late show']);
  assert.equal(day.text.includes('Clinic'), false);
  assert.equal(getToday(ws, { date: '2026-03-11', homeDir }).events[2].title, 'Doctor', 'the app shows it');

  const week = JSON.parse((await call('get_schedule', { dateRange: { from: '2026-03-16' } })).text);
  assert.deepEqual([week.from, week.to, week.events.length], ['2026-03-16', '2026-03-22', 1]);
  assert.equal((await call('get_schedule', { dateRange: { from: '2026-01-01', to: '2026-12-31' } })).isError, true);
  await client.close();
});
