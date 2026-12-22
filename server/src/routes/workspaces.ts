// REST routes for workspace management (PLAN.md "Routes" — Workspaces).
// Thin: all logic lives in services/workspaces.ts.

import { Router } from 'express';

import * as privacyService from '../services/privacy.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({ workspaces: workspaceService.listWorkspaces() });
});

router.get('/active', (_req, res, next) => {
  try {
    res.json({ workspace: workspaceService.getActiveWorkspace() });
  } catch (err) {
    next(err);
  }
});

// What agents may see over MCP (milestone 44): the excluded-project list.
router.get('/active/mcp-privacy', (_req, res, next) => {
  try {
    res.json(privacyService.getActiveMcpPrivacy());
  } catch (err) {
    next(err);
  }
});

router.put('/active/mcp-privacy', (req, res, next) => {
  try {
    res.json(privacyService.setActiveMcpPrivacy(req.body?.excludedProjects));
  } catch (err) {
    next(err);
  }
});

// Daily reminder (PLAN.md milestone 17), scoped to the active workspace:
// Settings → Alerts reads and writes its time here.
router.get('/active/reminder', (_req, res, next) => {
  try {
    res.json(workspaceService.getReminderSettings());
  } catch (err) {
    next(err);
  }
});

router.put('/active/reminder', (req, res, next) => {
  try {
    const { enabled, time } = req.body ?? {};
    if (typeof enabled !== 'boolean' || (time !== null && typeof time !== 'string')) {
      res.status(400).json({ error: 'enabled (boolean) and time (string | null) are required' });
      return;
    }
    res.json(workspaceService.setReminderSettings({ enabled, time }));
  } catch (err) {
    next(err);
  }
});

router.post('/', (req, res, next) => {
  try {
    const { path: workspacePath, name } = req.body ?? {};
    if ((workspacePath !== undefined && typeof workspacePath !== 'string') || (name !== undefined && typeof name !== 'string')) {
      res.status(400).json({ error: 'path and name must be text' });
      return;
    }
    const workspace = workspaceService.addWorkspace({ path: workspacePath, name });
    res.status(201).json({ workspace });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/open', (req, res, next) => {
  try {
    const workspace = workspaceService.openWorkspace(req.params.id);
    res.json({ workspace });
  } catch (err) {
    next(err);
  }
});

// Rename the display name and/or the folder on disk (in place, same parent).
router.patch('/:id', async (req, res, next) => {
  try {
    const { name, folderName } = req.body ?? {};
    if ((name !== undefined && typeof name !== 'string') || (folderName !== undefined && typeof folderName !== 'string')) {
      res.status(400).json({ error: 'name and folderName must be strings' });
      return;
    }
    if (!name?.trim() && !folderName?.trim()) {
      res.status(400).json({ error: 'name or folderName is required' });
      return;
    }
    const workspace = await workspaceService.renameWorkspace(req.params.id, { name, folderName });
    res.json({ workspace });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    workspaceService.removeWorkspace(req.params.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
