// Accounts, for admins (milestone 51). Thin: services/accounts.ts.

import { Router } from 'express';

import { actor, logAccount } from '../lib/accountLog.js';
import { HttpError } from '../lib/httpError.js';
import { readServerSettings, writeServerSettings } from '../lib/serverConfig.js';
import * as accounts from '../services/accounts.js';

const router = Router();

router.use((_req, _res, next) => {
  try {
    accounts.requireAdmin();
    next();
  } catch (err) {
    next(err);
  }
});

router.get('/', (_req, res, next) => {
  try {
    res.json({ accounts: accounts.listAccounts() });
  } catch (err) {
    next(err);
  }
});

router.post('/', (req, res, next) => {
  accounts.createAccount(req.body ?? {}).then((result) => res.status(201).json(result), next);
});

router.get('/settings', (_req, res, next) => {
  try {
    res.json(readServerSettings());
  } catch (err) {
    next(err);
  }
});

router.put('/settings', (req, res, next) => {
  try {
    const hosts: unknown = req.body?.allowedPrivateHosts;
    if (!Array.isArray(hosts) || hosts.length > 50 || !hosts.every((h) => typeof h === 'string' && /^[a-z0-9.:_-]{1,253}$/i.test(h))) {
      throw new HttpError('allowedPrivateHosts must be a list of host names or addresses', 400);
    }
    writeServerSettings({ allowedPrivateHosts: [...new Set(hosts.map((h: string) => h.toLowerCase()))] });
    logAccount(`allowed private hosts changed by ${actor()}`);
    res.json(readServerSettings());
  } catch (err) {
    next(err);
  }
});

router.patch('/:id', (req, res, next) => {
  try {
    res.json({ account: accounts.updateAccount(req.params.id, req.body ?? {}) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/password', (req, res, next) => {
  accounts.resetPassword(req.params.id).then((result) => res.json(result), next);
});

router.delete('/:id', (req, res, next) => {
  try {
    accounts.deleteAccount(req.params.id, req.query.deleteFiles === 'true');
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
