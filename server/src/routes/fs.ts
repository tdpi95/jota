// In-app folder browser (milestone 41, local mode only): lists and creates
// folders so a workspace can be picked without Electron's native dialog.
// Thin: the logic is in services/localDesktop.ts.

import { Router } from 'express';

import * as localDesktop from '../services/localDesktop.js';

const router = Router();

router.get('/dirs', (req, res, next) => {
  try {
    res.json(localDesktop.listDirs(req.query.path));
  } catch (err) {
    next(err);
  }
});

router.post('/dirs', (req, res, next) => {
  try {
    const { parent, name } = (req.body ?? {}) as { parent?: unknown; name?: unknown };
    res.status(201).json(localDesktop.createDir(parent, name));
  } catch (err) {
    next(err);
  }
});

export default router;
