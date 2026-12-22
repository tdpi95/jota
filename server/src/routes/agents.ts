// Connected assistants, for the signed-in person (milestones 52-53): their
// tokens, and approving a sign-in. Thin: services/agents.ts.

import { Router } from 'express';

import * as agents from '../services/agents.js';

const router = Router();

router.get('/', (req, res, next) => {
  try {
    res.json(agents.listAgents(req));
  } catch (err) {
    next(err);
  }
});

router.post('/tokens', (req, res, next) => {
  try {
    res.status(201).json(agents.createAgentToken(req.body ?? {}));
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', (req, res, next) => {
  try {
    agents.revokeAgent(req.params.id);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

router.post('/authorize/check', (req, res, next) => {
  agents.describeAuthorization(req, req.body?.params ?? {}).then((view) => res.json(view), next);
});

router.post('/authorize/approve', (req, res, next) => {
  agents.approveAuthorization(req, req.body?.params ?? {}, req.body?.choice ?? {}).then((result) => res.json(result), next);
});

export default router;
