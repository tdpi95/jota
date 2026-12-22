// Habits route (milestone 48). Thin: the logic is in services/habits.ts.

import { Router } from 'express';

import * as habitService from '../services/habits.js';
import * as workspaceService from '../services/workspaces.js';

const router = Router();

/** `GET /api/habits?date=`: habits with their streaks, as of that day. */
router.get('/', (req, res, next) => {
  try {
    const date = typeof req.query.date === 'string' ? req.query.date : undefined;
    res.json({ habits: habitService.getHabits(workspaceService.getActiveWorkspaceOrThrow().path, { date }) });
  } catch (err) {
    next(err);
  }
});

export default router;
