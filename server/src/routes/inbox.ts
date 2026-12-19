// Inbox route (milestone 47). Thin: the logic is in services/inbox.ts.

import { Router } from 'express';

import * as inboxService from '../services/inbox.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();

/** `GET /api/inbox`: the inbox's open tasks (empty when it doesn't exist yet). */
router.get('/', (_req, res, next) => {
  try {
    res.json(inboxService.getInbox(workspaceService.getActiveWorkspaceOrThrow().path));
  } catch (err) {
    next(err);
  }
});

export default router;
