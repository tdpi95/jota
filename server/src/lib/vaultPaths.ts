// Keeping file access inside a workspace.

import fs from 'node:fs';
import path from 'node:path';

import { HttpError } from './httpError.js';
import { getJotaMode } from './jotaHome.js';
import { getWorkspacesRoot } from './serverConfig.js';
import { currentUser } from './users.js';

/** `<dir>/<slug>.md`, for a slug that may come straight from a request
 * (`..%2F..%2Fother` decodes to a path). Both modes. */
export function markdownFile(dir: string, slug: string): string {
  if (typeof slug !== 'string' || slug === '' || /[/\\\0]/.test(slug)) throw new HttpError('not a valid name', 400);
  return path.join(dir, `${slug}.md`);
}

/** Server mode: the current user's folder, `<root>/<username>`. */
export function userWorkspacesDir(): string {
  return path.join(getWorkspacesRoot(), currentUser().username);
}

const outside = () => new HttpError('this workspace is outside your folder', 403);

/** Server mode: refuses a path that isn't directly inside the user's folder. */
export function assertOwnWorkspacePath(workspacePath: string): void {
  if (getJotaMode() !== 'server') return;
  if (path.dirname(workspacePath) !== userWorkspacesDir()) throw outside();
}

/**
 * Server mode: refuses a workspace that contains links, or is reached
 * through one: they could lead to another account's files. jota itself can't
 * create one there (git writes them as text), so checking when a workspace
 * is first used and after every pull is enough.
 */
export function assertNoLinks(workspacePath: string): void {
  if (getJotaMode() !== 'server') return;
  const root = path.join(fs.realpathSync(getWorkspacesRoot()), currentUser().username, path.basename(workspacePath));
  if (fs.realpathSync(workspacePath) !== root) throw outside();
  const gitObjects = path.join(workspacePath, '.git', 'objects');
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      // `.git` as a file points to a repository somewhere else.
      if (entry.isSymbolicLink() || (entry.name === '.git' && !entry.isDirectory())) {
        throw new HttpError(`this workspace contains a link (${path.relative(workspacePath, full)}), which jota doesn't follow on a server; remove it first`, 409);
      }
      if (entry.isDirectory() && full !== gitObjects) walk(full);
    }
  };
  walk(workspacePath);
}
