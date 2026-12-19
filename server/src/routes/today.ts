// `GET /api/today?date=YYYY-MM-DD` (milestone 45): the Dashboard brief card's
// data, the same day briefing the MCP `get_today` tool returns (without the
// MCP privacy filter: the app sees everything). Logic in services/today.ts.

import { Router } from 'express';

import * as todayService from '../services/today.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();

router.get('/', (req, res, next) => {
  try {
    const workspace = workspaceService.getActiveWorkspaceOrThrow();
    const date = typeof req.query.date === 'string' && req.query.date !== '' ? req.query.date : undefined;
    res.json(todayService.getToday(workspace.path, { date }));
  } catch (err) {
    next(err);
  }
});

export default router;
