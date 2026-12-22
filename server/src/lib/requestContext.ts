// Puts every API request in its context (milestone 50): the user it's from
// and the workspace its window is on.

import type { Request, RequestHandler } from 'express';

import { touchWorkspace } from '../services/workspaces.js';
import { runAsUser } from './context.js';
import { getJotaMode } from './jotaHome.js';

export const WORKSPACE_HEADER = 'X-Jota-Workspace';

/** Server mode: the account a request is signed in as, or null. */
export type IdentifyUser = (req: Request) => string | null;

/** The header, or for a plain link or image, which can't send one,
 * `?workspace=`. Only for reads: a write always comes from the app. */
function requestedWorkspace(req: Request): string | null {
  const header = req.get(WORKSPACE_HEADER);
  if (header) return header;
  const query = req.method === 'GET' ? req.query.workspace : undefined;
  return typeof query === 'string' && query !== '' ? query : null;
}

/** Nobody can sign in before milestone 51, so without `identifyUser` a
 * server-mode install refuses every request. */
export function requestContext(identifyUser: IdentifyUser = () => null): RequestHandler {
  return (req, res, next) => {
    let userId: string | null = null;
    if (getJotaMode() === 'server') {
      userId = identifyUser(req);
      if (userId === null) {
        res.status(401).json({ error: 'sign in first' });
        return;
      }
    }
    const workspaceId = requestedWorkspace(req);
    runAsUser(
      userId,
      () => {
        if (workspaceId !== null) touchWorkspace(workspaceId);
        next();
      },
      workspaceId,
    );
  };
}
