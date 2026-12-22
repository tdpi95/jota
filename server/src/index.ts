// Express app bootstrap. Exports `createApp`/`startServer` rather than just
// running at import time, so `jota serve` (cli/jota.ts) and the tests can
// start it in-process.

import express, { type ErrorRequestHandler, type Router } from 'express';
import type { Server } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { HttpError } from './lib/httpError.js';
import { ChangedElsewhereError } from './lib/editGuard.js';
import { getJotaMode, getPort } from './lib/jotaHome.js';
import { setPageHeaders } from './lib/appHeaders.js';
import { appVersion } from './lib/launcher.js';
import { localRequestGuard } from './lib/localRequestGuard.js';
import { runAsUser } from './lib/context.js';
import { requestContext } from './lib/requestContext.js';
import { checkServerSettings, getHost, getTrustedProxies } from './lib/serverConfig.js';
import { serverRequestGuard } from './lib/serverRequestGuard.js';
import { forEachUser } from './lib/users.js';
import agentsRouter from './routes/agents.js';
import alertsRouter, { telegramWebhookRouter } from './routes/alerts.js';
import attachmentsRouter from './routes/attachments.js';
import authRouter from './routes/auth.js';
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
import remoteMcpRouter from './routes/remoteMcp.js';
import reportsRouter from './routes/reports.js';
import searchRouter from './routes/search.js';
import syncRouter from './routes/sync.js';
import systemRouter from './routes/system.js';
import taskQueriesRouter from './routes/taskQueries.js';
import tasksRouter from './routes/tasks.js';
import usersRouter from './routes/users.js';
import vaultRouter from './routes/vault.js';
import webdavSyncRouter from './routes/webdavSync.js';
import workspacesRouter from './routes/workspaces.js';
import { setAccountActiveListener } from './services/accounts.js';
import { prepareFirstRun } from './services/auth.js';
import { restartReceiver, startAlertBot, stopAlertBot } from './services/alertBot.js';
import { setAlertLinkPort, startAlertScheduler } from './services/alerts.js';
import { startAutoSyncScheduler } from './services/autoSync.js';
import { startCalendarScheduler } from './services/schedule.js';
import * as workspaceService from './services/workspaces.js';

const handleServiceError: ErrorRequestHandler = (err, _req, res, _next) => {
  const statusCode = err instanceof HttpError ? err.statusCode : 500;
  const message = err instanceof Error ? err.message : 'internal error';
  if (statusCode === 500) console.error(err);
  res.status(statusCode).json({ error: message, ...(err instanceof HttpError && err.code ? { code: err.code } : {}), ...(err instanceof ChangedElsewhereError ? err.details : {}) });
};

/** Every signed-in API router, in matching order. The isolation test walks
 * this list, so a router mounted here is covered by it. */
export const API_ROUTERS: [string, Router][] = [
  ['/api/fs', fsRouter],
  ['/api/alerts', alertsRouter],
  ['/api/attachments', attachmentsRouter],
  ['/api/workspaces', workspacesRouter],
  ['/api/index', indexRouter],
  ['/api/vault/git', syncRouter],
  ['/api/vault/webdav', webdavSyncRouter],
  ['/api/vault/auto-sync', autoSyncRouter],
  ['/api/vault', vaultRouter],
  ['/api/projects', projectsRouter],
  ['/api/projects/:slug/tasks', tasksRouter],
  ['/api/tasks', taskQueriesRouter],
  ['/api/journal', journalRouter],
  ['/api/notes', notesRouter],
  ['/api/memory', memoryRouter],
  ['/api/today', todayRouter],
  ['/api/inbox', inboxRouter],
  ['/api/habits', habitsRouter],
  ['/api/schedule', scheduleRouter],
  ['/api/links', linksRouter],
  ['/api/calendar', calendarRouter],
  ['/api/reports', reportsRouter],
  ['/api/search', searchRouter],
  ['/api/preferences', preferencesRouter],
  ['/api/system', systemRouter],
  ['/api/users', usersRouter],
  ['/api/agents', agentsRouter],
];

export function createApp() {
  const app = express();
  const server = getJotaMode() === 'server';
  app.disable('x-powered-by');
  if (server) app.set('trust proxy', getTrustedProxies());
  // No CORS headers at all (milestone 40): the client is same-origin when
  // packaged and goes through Vite's proxy in dev, so only other sites would
  // ever use them. The guard rejects DNS-rebound and cross-site requests.
  // Telegram's webhook (milestone 42) arrives through the reverse proxy
  // with the public Host, so it sits ahead of the guard; its secret header
  // is its check.
  app.use('/bot/telegram', express.json({ limit: '1mb' }), telegramWebhookRouter);
  // Assistants from outside (milestones 52-53): tokens, never the cookie.
  if (server) app.use(remoteMcpRouter);
  app.use(server ? serverRequestGuard : localRequestGuard);
  app.use(express.json());

  // `app: 'jota'` lets the launcher tell a jota server from another program
  // that happens to hold the port (milestone 41).
  app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'jota', mode: getJotaMode(), ...(server ? {} : { version: appVersion(), pid: process.pid }) }));
  // Signing in. Everything after it needs a session in server mode.
  app.use('/api/auth', authRouter);
  // One place, ahead of every router: no route can be added without it.
  app.use('/api', requestContext);
  for (const [mount, router] of API_ROUTERS) app.use(mount, router);

  // Built app only: `jota serve` points this at the built client
  // (`client/dist`, inside the portable download or the repo). In dev,
  // Vite's own dev server serves the client instead and this is unset.
  const clientDistDir = process.env.CLIENT_DIST_DIR;
  if (clientDistDir) {
    app.use(express.static(clientDistDir, { setHeaders: (res, file) => file.endsWith('.html') && setPageHeaders(res) }));
    // SPA fallback: a hard refresh (or a window opened on a deep link)
    // on a client-side route like /projects/foo has no matching static
    // file — hand it index.html so react-router can take over, exactly
    // like Vite's dev server already does for the same paths.
    app.get(/^\/(?!api\/).*/, (_req, res) => {
      setPageHeaders(res);
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use(handleServiceError);
  return app;
}

/** Binds to 127.0.0.1 unless JOTA_HOST says otherwise, which only server
 * mode allows. */
export function startServer(port = 0, host = '127.0.0.1'): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    checkServerSettings(host);
    if (getJotaMode() === 'server') {
      prepareFirstRun();
      setAccountActiveListener((userId, active) => runAsUser(userId, active ? restartReceiver : stopAlertBot));
    }
    const app = createApp();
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
  startServer(getPort(), getHost())
    .then(({ port }) => console.log(`jota server listening on http://${getHost()}:${port}`))
    .catch((err) => {
      console.error('failed to start server:', err);
      process.exit(1);
    });
}
