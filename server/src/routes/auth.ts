// Signing in and out (milestone 51). Mounted ahead of the check that
// everything else needs, so each handler decides for itself.

import { Router } from 'express';

import * as auth from '../services/auth.js';

const router = Router();

router.get('/status', (req, res, next) => {
  try {
    res.json(auth.getAuthStatus(req));
  } catch (err) {
    next(err);
  }
});

router.post('/setup', (req, res, next) => {
  auth.setUp(req, res).then(() => res.status(204).end(), next);
});

router.post('/login', (req, res, next) => {
  auth.signIn(req, res).then(() => res.status(204).end(), next);
});

router.post('/logout', (req, res, next) => {
  try {
    auth.signOut(req, res, req.body?.everywhere === true);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

router.post('/password', (req, res, next) => {
  auth.changePassword(req, res).then(() => res.status(204).end(), next);
});

export default router;
