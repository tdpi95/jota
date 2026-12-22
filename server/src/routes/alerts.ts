// Alerts (milestone 42): thin handlers over services/alerts.ts and
// services/alertBot.ts.

import { Router } from 'express';

import * as alertBot from '../services/alertBot.js';
import * as alerts from '../services/alerts.js';

const router = Router();

router.get('/bot', (_req, res, next) => {
  alertBot.getAlertBotStatus().then((status) => res.json(status), next);
});

router.put('/bot', (req, res, next) => {
  const { channel, token } = req.body ?? {};
  alertBot.connectAlertBot(channel, token).then((status) => res.json(status), next);
});

router.delete('/bot', (_req, res, next) => {
  alertBot.disconnectAlertBot().then(() => res.status(204).end(), next);
});

router.post('/bot/pairing', (_req, res, next) => {
  alertBot.restartPairing().then((status) => res.json(status), next);
});

router.put('/bot/telegram-mode', (req, res, next) => {
  alertBot.setTelegramMode(req.body?.mode).then((status) => res.json(status), next);
});

router.post('/test', (_req, res, next) => {
  alerts.sendTestAlert().then((alert) => res.json({ ok: true, id: alert.id }), next);
});

router.get('/workspace', (_req, res, next) => {
  try {
    res.json(alerts.getWorkspaceAlertSettings());
  } catch (err) {
    next(err);
  }
});

router.put('/workspace', (req, res, next) => {
  try {
    res.json(alerts.setWorkspaceAlertsEnabled(req.body?.enabled));
  } catch (err) {
    next(err);
  }
});

router.get('/feed', (req, res, next) => {
  try {
    res.json(alerts.listAlertFeed(req.query.after));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', (req, res, next) => {
  try {
    res.json({ alert: alerts.getAlert(req.params.id) });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/snooze', (req, res, next) => {
  alerts.snoozeAlert(req.params.id).then((alert) => res.json({ alert }), next);
});

router.post('/:id/done', (req, res, next) => {
  alerts.completeAlert(req.params.id).then((alert) => res.json({ alert }), next);
});

export default router;

/** `POST /bot/telegram` (with the account's id in server mode), mounted ahead of the local-request guard: Telegram
 * calls it through the reverse proxy, and its secret header is the check. */
export const telegramWebhookRouter = Router();
telegramWebhookRouter.post(['/', '/:userId'], (req, res) => {
  const { userId } = req.params as { userId?: string };
  const status = alertBot.acceptTelegramWebhookFor(userId ?? null, req.get('X-Telegram-Bot-Api-Secret-Token'), req.body);
  res.status(status).json(status === 200 ? { ok: true } : { error: 'forbidden' });
});
