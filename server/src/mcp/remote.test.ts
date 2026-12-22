// Milestones 52-53: assistants connecting over /mcp, with a token or by
// signing in, and one account's assistant never reaching another's data.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';

import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { createApp } from '../index.js';
import { findClient, grantForToken, listGrants, refreshGrant, registerClient } from '../lib/agentGrants.js';
import { runAsUser } from '../lib/context.js';
import { hashPassword } from '../lib/password.js';
import { resetAttempts } from '../lib/rateLimit.js';
import { createSession } from '../lib/sessions.js';
import * as accounts from '../services/accounts.js';
import { rememberClientDocument } from '../services/agents.js';
import { createNote } from '../services/notes.js';
import { createProject, listProjects } from '../services/projects.js';
import { createTask } from '../services/tasks.js';
import { addWorkspace } from '../services/workspaces.js';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jota-remote-'));
const savedEnv = { ...process.env };
let home = '';
let n = 0;
let app: Server;
let origin = '';
let passwordHash = '';

beforeEach(async () => {
  home = path.join(scratch, `home${++n}`);
  const root = path.join(scratch, `root${n}`);
  fs.mkdirSync(home);
  fs.mkdirSync(root);
  Object.assign(process.env, { JOTA_MODE: 'server', JOTA_HOME: home, JOTA_WORKSPACES_ROOT: root });
  delete process.env.JOTA_PUBLIC_URL;
  resetAttempts();
  passwordHash ||= await hashPassword('correct horse battery');
  app = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => app.once('listening', () => resolve()));
  origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
afterEach(() => {
  app.closeAllConnections();
  app.close();
  for (const key of Object.keys(process.env)) if (key.startsWith('JOTA_') && savedEnv[key] === undefined) delete process.env[key];
  Object.assign(process.env, savedEnv);
});
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

async function person(username: string) {
  const { account } = await accounts.createAccount({ username });
  accounts.patchUser(account.id, () => ({ passwordHash, temporaryUntil: null }));
  const made = runAsUser(account.id, () => {
    const ws = addWorkspace({ name: 'home' });
    const other = addWorkspace({ name: 'work' });
    const project = createProject(ws.path, { name: `${username} project` });
    const task = createTask(ws.path, project.slug, { text: `${username} task` });
    const note = createNote(ws.path, { title: `${username} note`, body: `${username}-PRIVATE` });
    return { ws, other, project: project.slug, task: task.id, note: note.slug };
  });
  return { id: account.id, cookie: `jota_session=${createSession(account.id)}`, ...made };
}
type Person = Awaited<ReturnType<typeof person>>;

async function api(who: Person, method: string, route: string, body?: unknown) {
  const response = await fetch(`${origin}/api/agents${route}`, {
    method,
    headers: { Cookie: who.cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const token = async (who: Person, extra = {}) =>
  (await api(who, 'POST', '/tokens', { name: 'Claude Code', scope: 'write', workspaceId: who.ws.id, allWorkspaces: true, ...extra })).body as { token: string; agent: { id: string } };

async function connect(bearer: string): Promise<Client> {
  const client = new Client({ name: 'sdk', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${bearer}` } } }));
  return client;
}
async function tool(client: Client, name: string, args = {}) {
  const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: result.isError === true, text: result.content[0].text };
}
const lastCommit = (dir: string) => execFileSync('git', ['log', '-1', '--format=%B'], { cwd: dir, encoding: 'utf8' });

describe('/mcp with a token', () => {
  test('works as its account, names the assistant in git, and stops when revoked', async () => {
    const an = await person('an');
    const { token: bearer, agent } = await token(an);
    assert.ok(!fs.readFileSync(path.join(home, 'agents.json'), 'utf8').includes(bearer), 'only a hash is stored');
    assert.equal(fs.statSync(path.join(home, 'agents.json')).mode & 0o777, 0o600);
    const client = await connect(bearer);
    assert.match(client.getInstructions() ?? '', /recall/);

    const listed = await tool(client, 'list_workspaces');
    assert.ok(!listed.text.includes(scratch), 'no server paths');
    assert.deepEqual(JSON.parse(listed.text).map((w: { name: string; isDefault: boolean }) => [w.name, w.isDefault]), [['home', true], ['work', false]]);
    assert.equal((await tool(client, 'create_task', { projectSlug: an.project, text: 'From afar' })).isError, false);
    assert.match(lastCommit(an.ws.path), /^\[mcp:create_task\][^]*Jota-Client: claude-code/);
    assert.equal((await tool(client, 'create_note', { workspace: 'work', title: 'Elsewhere' })).isError, false);

    const shown = (await api(an, 'GET', '')).body;
    assert.equal(shown.url, `${origin}/mcp`);
    assert.ok(shown.agents[0].lastUsedAt);
    assert.ok(!JSON.stringify(shown).includes('Hash'));
    assert.equal((await api(an, 'DELETE', `/${agent.id}`)).status, 204);
    await assert.rejects(client.listTools());
  });

  test('scope decides which tools exist; hints say what they do', async () => {
    const an = await person('an');
    const names = async (scope: string) => (await (await connect((await token(an, { scope })).token)).listTools()).tools;
    const read = await names('read');
    assert.ok(read.length > 10 && read.every((t) => t.annotations?.readOnlyHint === true));
    const propose = (await names('propose')).filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort();
    assert.deepEqual(propose, ['forget', 'remember', 'update_memory']);
    const write = await names('write');
    assert.ok(write.every((t) => t.annotations?.openWorldHint === false));
    assert.deepEqual(write.filter((t) => t.annotations?.destructiveHint).map((t) => t.name).sort(), ['delete_note', 'delete_task', 'forget']);
    const reader = await connect((await token(an, { scope: 'read' })).token);
    assert.equal((await tool(reader, 'create_note', { title: 'no' })).isError, true);
  });

  test('every tool: another account’s workspace and ids lead nowhere', async () => {
    const an = await person('an');
    const binh = await person('binh');
    const client = await connect((await token(an)).token);
    const before = lastCommit(binh.ws.path);
    const { tools } = await client.listTools();
    assert.ok(tools.length > 28);
    const args = { projectSlug: binh.project, slug: binh.note, taskId: binh.task, date: '2026-12-22', query: 'PRIVATE', q: 'PRIVATE', text: 'x', title: 'x', name: 'x', body: 'x', markdown: 'x', toProject: binh.project, description: 'x', type: 'fact', target: binh.task };
    for (const { name } of tools) {
      for (const workspace of [undefined, binh.ws.id, binh.ws.path]) {
        const reply = await tool(client, name, workspace ? { ...args, workspace } : args);
        assert.ok(!reply.text.includes('binh-PRIVATE') && !reply.text.includes('binh task'), `${name} ${workspace}`);
        if (workspace && name !== 'list_workspaces') assert.equal(reply.isError, true, `${name} in another account's workspace`);
      }
    }
    assert.equal(lastCommit(binh.ws.path), before);
    // Two people at once, each only in their own.
    const theirs = await connect((await token(binh)).token);
    const [a, b] = await Promise.all([tool(client, 'list_projects'), tool(theirs, 'list_projects')]);
    assert.ok(a.text.includes('an project') && !a.text.includes('binh project'));
    assert.ok(b.text.includes('binh project') && !b.text.includes('"an project'));
  });

  test('can be kept to one workspace, and says so when that one is gone', async () => {
    const an = await person('an');
    const client = await connect((await token(an, { allWorkspaces: false })).token);
    assert.equal(JSON.parse((await tool(client, 'list_workspaces')).text).length, 1);
    assert.match((await tool(client, 'list_notes', { workspace: 'work' })).text, /may only use the workspace "home"/);
    assert.equal((await tool(client, 'list_notes', { workspace: 'home' })).isError, false);
    const registry = path.join(home, 'users', an.id, 'config.json');
    const config = JSON.parse(fs.readFileSync(registry, 'utf8'));
    fs.writeFileSync(registry, JSON.stringify({ ...config, workspaces: config.workspaces.filter((w: { name: string }) => w.name !== 'home') }));
    assert.match((await tool(client, 'list_notes')).text, /gone from jota/);
  });

  test('refused: no token, a wrong one, the cookie, a disabled or deleted account, a strange host', async () => {
    const an = await person('an');
    const binh = await person('binh');
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const send = (headers: Record<string, string>, method = 'POST') =>
      fetch(`${origin}/mcp`, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: method === 'POST' ? body : undefined });
    const none = await send({});
    assert.equal(none.status, 401);
    assert.equal(none.headers.get('www-authenticate'), `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="write"`);
    assert.equal((await send({ Cookie: an.cookie })).status, 401);
    assert.equal((await send({ Authorization: `Bearer ${'x'.repeat(48)}` })).status, 401);
    const auth = { Authorization: `Bearer ${(await token(an)).token}` };
    assert.equal((await send(auth)).status, 200);
    assert.equal((await send(auth, 'GET')).status, 405);
    assert.equal((await fetch(`${origin}/api/notes`, { headers: auth })).status, 401, 'a token is not a login');
    accounts.patchUser(an.id, () => ({ temporaryUntil: new Date(Date.now() + 1000).toISOString() }));
    assert.equal((await send(auth)).status, 401, 'password being reset');
    accounts.patchUser(an.id, () => ({ temporaryUntil: null, disabled: true }));
    assert.equal((await send(auth)).status, 401, 'disabled');
    accounts.patchUser(an.id, () => ({ disabled: false }));
    assert.equal((await send(auth)).status, 200, 'and back');
    const mine = await token(an);
    assert.equal((await api(binh, 'DELETE', `/${mine.agent.id}`)).status, 404);
    assert.deepEqual((await api(binh, 'GET', '')).body.agents, []);
    assert.equal((await api(binh, 'POST', '/tokens', { name: 'x', scope: 'write', workspaceId: an.ws.id, allWorkspaces: true })).status, 404);
    accounts.deleteAccount(an.id, false);
    assert.equal(listGrants(an.id).length, 0);
  });
});

/** An assistant as the SDK writes them: finds jota's sign-in by itself. */
class Assistant implements OAuthClientProvider {
  saved: Record<string, any> = {};
  goTo: URL | null = null;
  readonly redirectUrl = 'https://assistant.example/callback';
  get clientMetadata() {
    return { client_name: 'ChatGPT', redirect_uris: [this.redirectUrl], token_endpoint_auth_method: 'none' };
  }
  clientInformation = () => this.saved.client;
  saveClientInformation = (c: unknown) => void (this.saved.client = c);
  tokens = () => this.saved.tokens;
  saveTokens = (t: unknown) => void (this.saved.tokens = t);
  saveCodeVerifier = (v: string) => void (this.saved.verifier = v);
  codeVerifier = () => this.saved.verifier;
  invalidateCredentials = () => void delete this.saved.tokens;
  state = () => 'st4te';
  redirectToAuthorization = (url: URL) => void (this.goTo = url);
}

async function signIn(who: Person, choice = {}) {
  const assistant = new Assistant();
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: assistant });
  await assert.rejects(new Client({ name: 'x', version: '1' }).connect(transport), UnauthorizedError);
  const params = Object.fromEntries(assistant.goTo!.searchParams);
  const view = await api(who, 'POST', '/authorize/check', { params });
  const approved = await api(who, 'POST', '/authorize/approve', { params, choice: { scope: 'write', workspaceId: who.ws.id, allWorkspaces: false, ...choice } });
  const back = new URL(approved.body.redirectTo);
  return { assistant, transport, params, view, back };
}
const form = (route: string, body: Record<string, string>) => fetch(`${origin}/oauth/${route}`, { method: 'POST', body: new URLSearchParams(body) });

describe('signing in (OAuth)', () => {
  test('the whole flow with the SDK’s client, then revoking', async () => {
    const an = await person('an');
    const { assistant, transport, view, back } = await signIn(an, { scope: 'propose' });
    assert.equal(assistant.goTo!.pathname, '/oauth/authorize');
    assert.deepEqual([view.body.name, view.body.redirectHost, view.body.verifiedHost, view.body.maxScope, view.body.problem], ['ChatGPT', 'assistant.example', null, 'write', null]);
    assert.equal(back.origin + back.pathname, assistant.redirectUrl);
    assert.deepEqual([back.searchParams.get('state'), back.searchParams.get('iss')], ['st4te', origin]);
    await transport.finishAuth(back.searchParams.get('code')!);
    assert.equal(assistant.saved.tokens.scope, 'propose', 'told what was granted');
    const client = new Client({ name: 'x', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), { authProvider: assistant }));
    assert.ok(!(await client.listTools()).tools.some((t) => t.name === 'create_task'));
    const { agents } = (await api(an, 'GET', '')).body;
    assert.deepEqual([agents[0].name, agents[0].kind, agents[0].redirectHost], ['ChatGPT', 'oauth', 'assistant.example']);
    await api(an, 'DELETE', `/${agents[0].id}`);
    await assert.rejects(client.listTools(), UnauthorizedError);
    assert.ok(findClient(assistant.saved.client.client_id), 'stays registered, for connecting again');
  });

  test('codes: one use, the right verifier and client, and a second use ends the sign-in', async () => {
    const an = await person('an');
    const { assistant, params, back } = await signIn(an);
    const good = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: params.client_id, code_verifier: assistant.saved.verifier, redirect_uri: params.redirect_uri };
    const refused = async (change: Record<string, string>) => {
      const reply = await form('token', { ...good, ...change });
      return [reply.status, ((await reply.json()) as { error: string }).error];
    };
    assert.deepEqual(await refused({ code_verifier: 'v'.repeat(43) }), [400, 'invalid_grant']);
    assert.deepEqual(await refused({ client_id: 'c_other' }), [400, 'invalid_grant']);
    assert.deepEqual(await refused({ redirect_uri: 'https://evil.example/' }), [400, 'invalid_grant']);
    assert.deepEqual(await refused({ resource: 'https://elsewhere.example/mcp' }), [400, 'invalid_target']);
    assert.deepEqual(await refused({ grant_type: 'password' }), [400, 'unsupported_grant_type']);
    const ok = await form('token', { ...good, resource: `${origin}/mcp` });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const { access_token: access } = (await ok.json()) as { access_token: string };
    assert.ok(grantForToken(access));
    assert.deepEqual(await refused({}), [400, 'invalid_grant']);
    assert.equal(grantForToken(access), null);
  });

  test('refresh tokens rotate; an old copy used later ends the sign-in', async () => {
    const an = await person('an');
    const { assistant, transport, params, back } = await signIn(an);
    await transport.finishAuth(back.searchParams.get('code')!);
    const first = assistant.saved.tokens;
    const reply = await form('token', { grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: params.client_id });
    const second = (await reply.json()) as { access_token: string; refresh_token: string };
    assert.equal(reply.status, 200);
    assert.notEqual(second.refresh_token, first.refresh_token);
    const yes = () => true;
    assert.ok(refreshGrant(first.refresh_token, params.client_id, yes), 'a lost answer can be asked for again at once');
    assert.equal(refreshGrant(second.refresh_token, params.client_id, () => false), null);
    assert.equal(refreshGrant(second.refresh_token, 'c_other', yes), null);
    assert.ok(refreshGrant(second.refresh_token, params.client_id, yes), 'neither spent it');
    assert.equal(grantForToken(second.access_token, Date.now() + 3601_000), null, 'expires');
    assert.equal(refreshGrant(first.refresh_token, params.client_id, yes, undefined, Date.now() + 600_000), null);
    assert.equal(listGrants(an.id).length, 0);
  });

  test('requests that can’t be trusted go nowhere', async () => {
    const an = await person('an');
    const client = registerClient('Tool', ['http://127.0.0.1/callback', 'https://ok.example/cb']);
    const challenge = crypto.createHash('sha256').update('v'.repeat(43)).digest('base64url');
    const params = { client_id: client.id, redirect_uri: 'https://ok.example/cb', response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', scope: 'read' };
    const check = (change: Record<string, unknown>) => api(an, 'POST', '/authorize/check', { params: { ...params, ...change } });
    assert.equal((await check({ redirect_uri: 'https://ok.example/cb?x=1' })).status, 400);
    assert.equal((await check({ redirect_uri: 'https://ok.example:444/cb' })).status, 400);
    assert.equal((await check({ redirect_uri: 'javascript:alert(1)' })).status, 400);
    assert.equal((await check({ redirect_uri: undefined })).status, 400);
    assert.equal((await check({ client_id: 'https://127.0.0.1/client.json' })).status, 400, 'private address');
    assert.equal((await check({ redirect_uri: 'http://127.0.0.1:3118/callback' })).body.local, true, 'any port on this computer');
    const plain = await check({ code_challenge_method: 'plain', state: 's' });
    assert.match(plain.body.problem, /S256/);
    assert.deepEqual([...new URL(plain.body.cancelUrl).searchParams.keys()], ['error', 'error_description', 'state', 'iss']);
    const choice = { scope: 'read', workspaceId: an.ws.id, allWorkspaces: false };
    const approve = (p: object, c: object) => api(an, 'POST', '/authorize/approve', { params: { ...params, ...p }, choice: { ...choice, ...c } });
    assert.equal((await approve({ code_challenge_method: 'plain' }, {})).status, 400);
    assert.equal((await approve({}, { scope: 'write' })).status, 400, 'more than it asked for');
    const binh = await person('binh');
    assert.equal((await approve({}, { workspaceId: binh.ws.id })).status, 404);
    assert.equal((await approve({}, {})).status, 200);
    const cross = await fetch(`${origin}/api/agents/authorize/approve`, { method: 'POST', headers: { Cookie: an.cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ params, choice }) });
    assert.equal(cross.status, 403);
  });

  test('registering is limited and strict; discovery answers in JSON', async () => {
    const register = (body: unknown) => fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    for (const uris of [[], ['http://evil.example/cb'], ['cursor://x'], ['https://a.example/#x']]) assert.equal((await register({ redirect_uris: uris })).status, 400);
    let last = 0;
    for (let i = 0; i < 20; i++) last = (await register({ redirect_uris: ['https://a.example/cb'] })).status;
    assert.equal(last, 429);
    const meta = (await (await fetch(`${origin}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    assert.equal(meta.issuer, origin);
    assert.deepEqual(meta.token_endpoint_auth_methods_supported, ['none']);
    const resource = (await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    assert.deepEqual([resource.resource, resource.authorization_servers], [`${origin}/mcp`, [origin]]);
    assert.equal((await fetch(`${origin}/.well-known/openid-configuration`)).status, 404);
  });

  test('a published client document is named by who published it', async () => {
    const an = await person('an');
    const id = 'https://claude.example/client.json';
    rememberClientDocument({ id, name: 'Claude', redirectUris: ['https://claude.example/cb'], verifiedHost: 'claude.example' });
    const params = { client_id: id, redirect_uri: 'https://claude.example/cb', response_type: 'code', code_challenge: 'c'.repeat(43), code_challenge_method: 'S256' };
    assert.equal((await api(an, 'POST', '/authorize/check', { params })).body.verifiedHost, 'claude.example');
    assert.equal((await api(an, 'POST', '/authorize/approve', { params, choice: { scope: 'write', workspaceId: an.ws.id, allWorkspaces: true } })).status, 200);
  });

  test('local mode has none of it', async () => {
    const an = await person('an');
    assert.ok(runAsUser(an.id, () => listProjects(an.ws.path)).length > 0);
    process.env.JOTA_MODE = 'local';
    const local = createApp().listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => local.once('listening', () => resolve()));
    const at = `http://127.0.0.1:${(local.address() as AddressInfo).port}`;
    try {
      assert.equal((await fetch(`${at}/mcp`, { method: 'POST' })).status, 404);
      assert.equal((await fetch(`${at}/api/agents`)).status, 404);
    } finally {
      local.closeAllConnections();
      local.close();
    }
  });
});
