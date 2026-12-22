// Puts every API request in its context (milestone 50): the user it's from
// and the workspace its window is on. In server mode this is also the login
// check (milestone 51), in one place ahead of every router.

import type { Request, RequestHandler } from 'express';

import { mustChangePassword, signedInUser } from '../services/auth.js';
import { requireKnownWorkspace, touchWorkspace } from '../services/workspaces.js';
import { runAsUser } from './context.js';
import { getJotaMode } from './jotaHome.js';

export const WORKSPACE_HEADER = 'X-Jota-Workspace';

/** The header, or for a plain link or image, which can't send one,
 * `?workspace=`. Only for reads: a write always comes from the app. */
function requestedWorkspace(req: Request): string | null {
  const header = req.get(WORKSPACE_HEADER);
  if (header) return header;
  const query = req.method === 'GET' ? req.query.workspace : undefined;
  return typeof query === 'string' && query !== '' ? query : null;
}

export const requestContext: RequestHandler = (req, res, next) => {
  let userId: string | null = null;
  if (getJotaMode() === 'server') {
    const user = signedInUser(req);
    if (!user) {
      res.status(401).json({ error: 'sign in first', code: 'sign-in' });
      return;
    }
    if (mustChangePassword(user)) {
      res.status(403).json({ error: 'choose your own password first', code: 'change-password' });
      return;
    }
    userId = user.id;
  }
  const workspaceId = requestedWorkspace(req);
  runAsUser(
    userId,
    () => {
      if (workspaceId !== null) {
        // Here, not in each route, so none can forget it.
        requireKnownWorkspace(workspaceId);
        touchWorkspace(workspaceId);
      }
      next();
    },
    workspaceId,
  );
};
