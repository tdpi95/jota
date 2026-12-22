#!/usr/bin/env node
// MCP server entrypoint (PLAN.md "Agent access via MCP", milestone 10) — a
// standalone stdio process, separate from the Express server, exposing the
// same services/*.ts functions the REST routes use as MCP tools. Registered
// with an MCP host via `claude mcp add` or `.mcp.json`; never imported by
// the Express app.

import path from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { runAsUser } from '../lib/context.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { isActiveUser } from '../lib/users.js';
import { ensureGitHistory } from '../lib/vaultGit.js';
import { scaffoldWorkspaceDirs } from '../lib/workspaces.js';
import { findByLogin } from '../services/accounts.js';
import { getActiveWorkspace, listWorkspaces } from '../services/workspaces.js';
import { MCP_INSTRUCTIONS, parseMcpScope, registerTools, type DefaultWorkspace } from './tools.js';

/**
 * Resolves this process's *default* workspace, once, at startup:
 * `JOTA_WORKSPACE` if set, else the app registry's currently-active
 * workspace. Every tool also takes an optional `workspace` argument to reach
 * any other registered workspace (milestone 39); this default is only what a
 * call without one targets. Resolved exactly once — not re-read per tool
 * call — so an agent's default vault can't silently change mid-conversation
 * just because someone switched workspaces in the running app (PLAN.md: "MCP
 * is decoupled from 'whichever workspace the app has open'"). The registry id
 * is kept alongside the path so a later rename of that workspace is followed.
 */
function resolveDefaultWorkspace(): DefaultWorkspace {
  const envPath = process.env.JOTA_WORKSPACE?.trim();
  if (envPath) {
    const resolved = path.resolve(envPath);
    const registered = listWorkspaces().find((w) => path.resolve(w.path) === resolved);
    return { path: envPath, id: registered?.id ?? null };
  }

  const active = getActiveWorkspace();
  if (!active) {
    throw new Error(
      'No workspace to target: set the JOTA_WORKSPACE environment variable to a workspace path, or open one in the jota app first.',
    );
  }
  return { path: active.path, id: active.id };
}

/** On a server host, whose data this is must be said: `jota mcp --user an`
 * (or JOTA_MCP_USER). Null in local mode, which has no accounts. */
function resolveUser(): string | null {
  if (getJotaMode() === 'local') return null;
  const flag = process.argv.indexOf('--user');
  const login = (flag > 0 ? process.argv[flag + 1] : process.env.JOTA_MCP_USER)?.trim();
  if (!login) throw new Error('this jota has accounts: say whose with `jota mcp --user <name>`');
  const user = findByLogin(login);
  if (!user || !isActiveUser(user)) throw new Error(`no active account "${login}"`);
  return user.id;
}

async function main() {
  const userId = resolveUser();
  const run = <T>(fn: () => T): T => runAsUser(userId, fn);
  await run(() => serve(run));
}

async function serve(run: <T>(fn: () => T) => T) {
  const defaultWorkspace = resolveDefaultWorkspace();
  const workspacePath = defaultWorkspace.path;

  // Self-heal the same way opening a workspace in the app does (PLAN.md
  // "Workspaces": ".jota/ ... otherwise travels with the folder if
  // copied ... or self-heals via reconciliation") — lets an MCP host point
  // straight at a plain folder that was never registered through the app.
  scaffoldWorkspaceDirs(workspacePath);
  ensureGitHistory(workspacePath);

  // JOTA_MCP_SCOPE (milestone 44): read | propose | write (default). Set per
  // MCP config, so each assistant gets its own; Phase 8's tokens will carry
  // the same scope for remote MCP.
  const scope = parseMcpScope(process.env.JOTA_MCP_SCOPE);
  const server = new McpServer({ name: 'jota', version: '0.1.0' }, { instructions: MCP_INSTRUCTIONS });
  registerTools(server, defaultWorkspace, { scope, run });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr only — stdout is the JSON-RPC transport channel.
  console.error(`jota MCP server running on stdio, default workspace: ${workspacePath}, scope: ${scope} (tools take an optional "workspace" argument to reach any other)`);
}

main().catch((err) => {
  console.error('jota MCP server failed to start:', err);
  process.exit(1);
});
