// Calendar feed routes (milestone 49). Thin: the logic is in
// services/schedule.ts. No response ever carries a feed's link.

import { Router } from 'express';

import * as scheduleService from '../services/schedule.js';
import { getActiveWorkspaceOrThrow } from '../services/workspaces.js';

const router = Router();

/** `GET /api/schedule?from=&to=`: events between two days, inclusive. */
router.get('/', (req, res, next) => {
  try {
    const { from, to } = req.query;
    res.json(
      scheduleService.getSchedule(getActiveWorkspaceOrThrow().path, {
        from: typeof from === 'string' ? from : undefined,
        to: typeof to === 'string' ? to : undefined,
      }),
    );
  } catch (err) {
    next(err);
  }
});

router.get('/feeds', (_req, res, next) => {
  try {
    res.json({ feeds: scheduleService.listCalendarFeeds() });
  } catch (err) {
    next(err);
  }
});

router.post('/feeds', async (req, res, next) => {
  try {
    const { url, name } = req.body ?? {};
    res.status(201).json({ feed: await scheduleService.addCalendarFeed({ url, name }) });
  } catch (err) {
    next(err);
  }
});

router.post('/feeds/refresh', async (_req, res, next) => {
  try {
    res.json({ feeds: await scheduleService.refreshActiveFeeds() });
  } catch (err) {
    next(err);
  }
});

router.delete('/feeds/:id', (req, res, next) => {
  try {
    scheduleService.removeCalendarFeed(req.params.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
