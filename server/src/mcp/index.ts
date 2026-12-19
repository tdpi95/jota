#!/usr/bin/env node
// MCP server entrypoint (PLAN.md "Agent access via MCP", milestone 10) — a
// standalone stdio process, separate from the Express server, exposing the
// same services/*.ts functions the REST routes use as MCP tools. Registered
// with an MCP host via `claude mcp add` or `.mcp.json`; never imported by
// the Express app.

import path from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { ensureGitHistory } from '../lib/vaultGit.js';
import { scaffoldWorkspaceDirs } from '../lib/workspaces.js';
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

async function main() {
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
  registerTools(server, defaultWorkspace, { scope });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr only — stdout is the JSON-RPC transport channel.
  console.error(`jota MCP server running on stdio, default workspace: ${workspacePath}, scope: ${scope} (tools take an optional "workspace" argument to reach any other)`);
}

main().catch((err) => {
  console.error('jota MCP server failed to start:', err);
  process.exit(1);
});
