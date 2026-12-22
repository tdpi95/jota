// Express app bootstrap. Exports `createApp`/`startServer` rather than just
// running at import time, so `jota serve` (cli/jota.ts) and the tests can
// start it in-process.

import express, { type ErrorRequestHandler } from 'express';
import type { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { HttpError } from './lib/httpError.js';
import { getJotaMode, getPort } from './lib/jotaHome.js';
import { appVersion } from './lib/launcher.js';
import { localRequestGuard } from './lib/localRequestGuard.js';
import { requestContext, type IdentifyUser } from './lib/requestContext.js';
import { forEachUser } from './lib/users.js';
import alertsRouter, { telegramWebhookRouter } from './routes/alerts.js';
import attachmentsRouter from './routes/attachments.js';
import autoSyncRouter from './routes/autoSync.js';
import calendarRouter from './routes/calendar.js';
import fsRouter from './routes/fs.js';
import indexRouter from './routes/index.js';
import journalRouter from './routes/journal.js';
import linksRouter from './routes/links.js';
import memoryRouter from './routes/memory.js';
import todayRouter from './routes/today.js';
import inboxRouter from './routes/inbox.js';
import habitsRouter from './routes/habits.js';
import scheduleRouter from './routes/schedule.js';
import notesRouter from './routes/notes.js';
import preferencesRouter from './routes/preferences.js';
import projectsRouter from './routes/projects.js';
import reportsRouter from './routes/reports.js';
import searchRouter from './routes/search.js';
import syncRouter from './routes/sync.js';
import systemRouter from './routes/system.js';
import taskQueriesRouter from './routes/taskQueries.js';
import tasksRouter from './routes/tasks.js';
import vaultRouter from './routes/vault.js';
import webdavSyncRouter from './routes/webdavSync.js';
import workspacesRouter from './routes/workspaces.js';
import { startAlertBot } from './services/alertBot.js';
import { setAlertLinkPort, startAlertScheduler } from './services/alerts.js';
import { startAutoSyncScheduler } from './services/autoSync.js';
import { startCalendarScheduler } from './services/schedule.js';
import * as workspaceService from './services/workspaces.js';

const handleServiceError: ErrorRequestHandler = (err, _req, res, _next) => {
  const statusCode = err instanceof HttpError ? err.statusCode : 500;
  const message = err instanceof Error ? err.message : 'internal error';
  if (statusCode === 500) console.error(err);
  res.status(statusCode).json({ error: message, ...(err instanceof HttpError && err.code ? { code: err.code } : {}) });
};

export interface AppOptions {
  /** Server mode: who a request is from (milestone 51's session check). */
  identifyUser?: IdentifyUser;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  // No CORS headers at all (milestone 40): the client is same-origin when
  // packaged and goes through Vite's proxy in dev, so only other sites would
  // ever use them. The guard rejects DNS-rebound and cross-site requests.
  // Telegram's webhook (milestone 42) arrives through the reverse proxy
  // with the public Host, so it sits ahead of the guard; its secret header
  // is its check.
  app.use('/bot/telegram', express.json({ limit: '1mb' }), telegramWebhookRouter);
  app.use(localRequestGuard);
  app.use(express.json());

  // `app: 'jota'` lets the launcher tell a jota server from another program
  // that happens to hold the port (milestone 41).
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'jota', version: appVersion(), mode: getJotaMode(), pid: process.pid }));
  // One place, ahead of every router: no route can be added without it.
  app.use('/api', requestContext(options.identifyUser));
  app.use('/api/fs', fsRouter);
  app.use('/api/alerts', alertsRouter);
  app.use('/api/attachments', attachmentsRouter);
  app.use('/api/workspaces', workspacesRouter);
  app.use('/api/index', indexRouter);
  app.use('/api/vault/git', syncRouter);
  app.use('/api/vault/webdav', webdavSyncRouter);
  app.use('/api/vault/auto-sync', autoSyncRouter);
  app.use('/api/vault', vaultRouter);
  app.use('/api/projects', projectsRouter);
  app.use('/api/projects/:slug/tasks', tasksRouter);
  app.use('/api/tasks', taskQueriesRouter);
  app.use('/api/journal', journalRouter);
  app.use('/api/notes', notesRouter);
  app.use('/api/memory', memoryRouter);
  app.use('/api/today', todayRouter);
  app.use('/api/inbox', inboxRouter);
  app.use('/api/habits', habitsRouter);
  app.use('/api/schedule', scheduleRouter);
  app.use('/api/links', linksRouter);
  app.use('/api/calendar', calendarRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/search', searchRouter);
  app.use('/api/preferences', preferencesRouter);
  app.use('/api/system', systemRouter);

  // Built app only: `jota serve` points this at the built client
  // (`client/dist`, inside the portable download or the repo). In dev,
  // Vite's own dev server serves the client instead and this is unset.
  const clientDistDir = process.env.CLIENT_DIST_DIR;
  if (clientDistDir) {
    app.use(express.static(clientDistDir));
    // SPA fallback: a hard refresh (or a window opened on a deep link)
    // on a client-side route like /projects/foo has no matching static
    // file — hand it index.html so react-router can take over, exactly
    // like Vite's dev server already does for the same paths.
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use(handleServiceError);
  return app;
}

/** Binds to 127.0.0.1 only — no external network exposure (PLAN.md). */
export function startServer(port = 0, host = '127.0.0.1', options: AppOptions = {}): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const app = createApp(options);
    const server = app.listen(port, host, () => {
      // Reconcile whatever workspace is already active at process boot
      // (PLAN.md "Sync strategy — reconciliation ... runs whenever a
      // workspace is opened, not just process boot" — the "not just" half
      // was never actually wired in until this was found via a real bug:
      // a workspace already open before a schema/cache upgrade — e.g.
      // milestone 25's `body`/FTS columns — never got backfilled, since the
      // only thing that ever called `reconcileWorkspace` was a mutating
      // write, and a process restart with an already-active workspace
      // triggers neither `addWorkspace` nor `openWorkspace`, just this).
      // Best-effort, same footing as every other reconcile call: log and
      // continue, never fail startup over it.
      // Per user since milestone 50; a workspace another window is still on
      // is brought up to date by its first request.
      void forEachUser('index', undefined, () => {
        const active = workspaceService.getActiveWorkspace();
        if (active) workspaceService.touchWorkspace(active.id);
      });
      if (getJotaMode() === 'server' && !options.identifyUser) {
        console.warn('server mode has no sign-in yet (milestone 51): every API request will be refused');
      }
      // Auto sync (PLAN.md "Auto sync") lives with the listening server, not
      // createApp, so tests that build an app never start a timer.
      const stopAutoSync = startAutoSyncScheduler();
      server.once('close', stopAutoSync);
      // Calendar feeds (milestone 49): fetched now and every 15 minutes.
      server.once('close', startCalendarScheduler());
      const address = server.address();
      const actualPort = typeof address === 'object' && address !== null ? address.port : port;
      // Alerts (milestone 42): the scheduler and the bot's receive loop.
      setAlertLinkPort(actualPort);
      const stopAlerts = startAlertScheduler();
      const stopAlertBot = startAlertBot();
      server.once('close', () => {
        stopAlerts();
        stopAlertBot();
      });
      resolve({ server, port: actualPort });
    });
    server.once('error', reject);
  });
}

const isMainModule = process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMainModule) {
  startServer(getPort())
    .then(({ port }) => console.log(`jota server listening on http://127.0.0.1:${port}`))
    .catch((err) => {
      console.error('failed to start server:', err);
      process.exit(1);
    });
}
