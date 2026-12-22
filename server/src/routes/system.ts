// Environment/capability checks that aren't scoped to any workspace —
// "is this machine set up correctly to run jota" rather than vault
// content. Backs Settings' "git not found" notice and its MCP setup
// instructions (both new, requested directly rather than in PLAN.md's
// original milestone list — see PROGRESS.md's milestone 18 notes).

import { Router } from 'express';

import { getJotaMode } from '../lib/jotaHome.js';
import { getMcpLaunchInfo } from '../lib/mcpInfo.js';
import { isGitAvailable } from '../lib/vaultGit.js';
import * as localDesktop from '../services/localDesktop.js';

const router = Router();

router.get('/git-available', (_req, res) => {
  res.json({ available: isGitAvailable() });
});

// How to launch this app's own standalone MCP server entrypoint — used by
// Settings' "Agent access" section to build copy-pasteable config snippets
// for MCP hosts (Claude Desktop, Codex, etc.) without the user having to
// hunt down a path or figure out the right command themselves. Resolved
// from *this* module's own `import.meta.url` (not process.cwd()) so it's
// correct no matter where the server process was launched from (repo
// root, server/, or a packaged app) — see lib/mcpInfo.ts.
router.get('/mcp-info', (_req, res) => {
  if (getJotaMode() === 'server') {
    res.status(404).json({ error: 'only available in local mode' }); // remote access for assistants is milestone 52
    return;
  }
  res.json(getMcpLaunchInfo(import.meta.url));
});

// Local mode (milestone 41): which mode the server runs in, so the client
// knows whether the folder browser / open-in-OS / Run at login exist.
router.get('/info', (_req, res) => {
  res.json(localDesktop.getSystemInfo());
});

// Opens a registered workspace folder ({target: 'workspace', path}) or an
// active-workspace attachment ({target: 'attachment', path:
// 'attachments/<folder>/<file>'}) with the OS's default app. Local mode only.
router.post('/open', async (req, res, next) => {
  try {
    const { target, path } = (req.body ?? {}) as { target?: unknown; path?: unknown };
    if (target === 'workspace') res.json(await localDesktop.openWorkspaceFolder(path));
    else if (target === 'attachment') res.json(await localDesktop.openAttachment(path));
    else throw new localDesktop.LocalDesktopError('target must be "workspace" or "attachment"', 400);
  } catch (err) {
    next(err);
  }
});

router.get('/login-service', (_req, res, next) => {
  try {
    res.json(localDesktop.getLoginService());
  } catch (err) {
    next(err);
  }
});

router.put('/login-service', (req, res, next) => {
  try {
    res.json(localDesktop.setLoginService((req.body ?? {}).enabled));
  } catch (err) {
    next(err);
  }
});

export default router;
