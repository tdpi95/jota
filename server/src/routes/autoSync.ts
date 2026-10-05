// Auto sync routes (PLAN.md "Auto sync"). Thin: all logic lives in
// services/autoSync.ts. Mounted at /api/vault/auto-sync. Provider-agnostic,
// like `DELETE /api/vault/sync`: the scheduler syncs whichever provider is
// active for the workspace.

import { Router } from 'express';

import * as autoSyncService from '../services/autoSync.js';

const router = Router();

router.get('/', (_req, res, next) => {
  try {
    res.json(autoSyncService.getAutoSyncStatus());
  } catch (err) {
    next(err);
  }
});

router.put('/', (req, res, next) => {
  try {
    const { intervalMinutes } = req.body ?? {};
    if (intervalMinutes !== null && typeof intervalMinutes !== 'number') {
      res.status(400).json({ error: 'intervalMinutes must be a number or null' });
      return;
    }
    res.json(autoSyncService.setAutoSyncInterval(intervalMinutes));
  } catch (err) {
    next(err);
  }
});

export default router;
