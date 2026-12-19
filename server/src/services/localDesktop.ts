// Local-mode-only desktop features (milestone 41, PLAN.md "Local mode"):
// the in-app folder browser, opening a workspace folder or an attachment in
// the OS's own apps, and the "Run at login" toggle. They replace what the
// Electron preload bridge did. Every function refuses with 404 outside local
// mode: on a self-hosted server the user and the server don't share a
// machine, so browsing its disk or opening files on it would be wrong.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HttpError } from '../lib/httpError.js';
import { getJotaMode } from '../lib/jotaHome.js';
import { appVersion, loginServiceUnavailableReason } from '../lib/launcher.js';
import { installLoginService, isLoginServiceInstalled, uninstallLoginService } from '../lib/loginService.js';
import { openWithOs } from '../lib/osOpen.js';
import * as attachmentService from './attachments.js';
import * as workspaceService from './workspaces.js';

export class LocalDesktopError extends HttpError {
  constructor(message: string, statusCode: number) {
    super(message, statusCode);
    this.name = 'LocalDesktopError';
  }
}

function requireLocalMode(): void {
  if (getJotaMode() !== 'local') throw new LocalDesktopError('only available in local mode', 404);
}

export interface SystemInfo {
  app: 'jota';
  version: string;
  mode: 'local' | 'server';
  platform: NodeJS.Platform;
  /** Folder browser, open-in-OS and the login-service toggle exist. */
  localFeatures: boolean;
}

export function getSystemInfo(): SystemInfo {
  const mode = getJotaMode();
  return { app: 'jota', version: appVersion(), mode, platform: process.platform, localFeatures: mode === 'local' };
}

// --- Folder browser -----------------------------------------------------------

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirListing {
  path: string;
  parent: string | null;
  home: string;
  /** Filesystem roots to jump to: `/`, or the drive letters on Windows. */
  roots: string[];
  entries: DirEntry[];
}

function listRoots(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const roots: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (fs.existsSync(root)) roots.push(root);
  }
  return roots;
}

function resolveDir(requested: unknown): string {
  if (requested === undefined || requested === null || requested === '') return os.homedir();
  if (typeof requested !== 'string') throw new LocalDesktopError('path must be a string', 400);
  const expanded = requested === '~' || requested.startsWith('~/') ? path.join(os.homedir(), requested.slice(1)) : requested;
  if (!path.isAbsolute(expanded)) throw new LocalDesktopError('path must be absolute', 400);
  return path.resolve(expanded);
}

/** Subdirectories of `requested` (default: the home folder). Names only, no
 * file contents. Hidden folders (leading dot) are left out; type a path to
 * reach one. */
export function listDirs(requested: unknown): DirListing {
  requireLocalMode();
  const dir = resolveDir(requested);
  let dirents: fs.Dirent[];
  try {
    if (!fs.statSync(dir).isDirectory()) throw new LocalDesktopError(`not a folder: ${dir}`, 400);
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err instanceof LocalDesktopError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new LocalDesktopError(`folder not found: ${dir}`, 404);
    if (code === 'EACCES' || code === 'EPERM') throw new LocalDesktopError(`no permission to read ${dir}`, 403);
    throw err;
  }
  const entries: DirEntry[] = [];
  for (const d of dirents) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    let isDir = d.isDirectory();
    if (!isDir && d.isSymbolicLink()) {
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        isDir = false; // dangling link
      }
    }
    if (isDir) entries.push({ name: d.name, path: full });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? null : parent, home: os.homedir(), roots: listRoots(), entries };
}

/** Creates `<parent>/<name>` ("New folder here") and returns its path. */
export function createDir(parent: unknown, name: unknown): { path: string } {
  requireLocalMode();
  const dir = resolveDir(parent);
  if (typeof name !== 'string' || name.trim() === '') throw new LocalDesktopError('name is required', 400);
  const trimmed = name.trim();
  if (trimmed === '.' || trimmed === '..' || /[/\\]/.test(trimmed) || (process.platform === 'win32' && /[<>:"|?*]/.test(trimmed))) {
    throw new LocalDesktopError(`not a valid folder name: ${trimmed}`, 400);
  }
  const full = path.join(dir, trimmed);
  try {
    fs.mkdirSync(full);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new LocalDesktopError(`already exists: ${full}`, 409);
    if (code === 'ENOENT') throw new LocalDesktopError(`folder not found: ${dir}`, 404);
    if (code === 'EACCES' || code === 'EPERM') throw new LocalDesktopError(`no permission to create a folder in ${dir}`, 403);
    throw err;
  }
  return { path: full };
}

// --- Open in the OS -----------------------------------------------------------

function isSafePathSegment(segment: string): boolean {
  return segment.length > 0 && segment !== '.' && segment !== '..' && !segment.includes('/') && !segment.includes('\\');
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => path.resolve(p).replace(/[/\\]+$/, '');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/** Opens a registered workspace's folder in the file manager. Only
 * registered workspace folders, never an arbitrary path. */
export async function openWorkspaceFolder(folderPath: unknown, homeDir?: string): Promise<{ opened: boolean }> {
  requireLocalMode();
  if (typeof folderPath !== 'string' || folderPath === '') throw new LocalDesktopError('path is required', 400);
  const workspace = workspaceService.listWorkspaces(homeDir).find((w) => samePath(w.path, folderPath));
  if (!workspace) throw new LocalDesktopError(`not a registered workspace folder: ${folderPath}`, 404);
  return { opened: await openWithOs(workspace.path) };
}

/** Opens `attachments/<folder>/<file>` of the active workspace with the OS's
 * default app for its type. Same checks Electron's main process made. */
export async function openAttachment(relPath: unknown, homeDir?: string): Promise<{ opened: boolean }> {
  requireLocalMode();
  if (typeof relPath !== 'string') throw new LocalDesktopError('path is required', 400);
  const match = /^attachments\/([^/]+)\/([^/]+)$/.exec(relPath);
  if (!match) throw new LocalDesktopError('path must look like attachments/<folder>/<file>', 400);
  let folder: string;
  let filename: string;
  try {
    folder = decodeURIComponent(match[1]);
    filename = decodeURIComponent(match[2]);
  } catch {
    throw new LocalDesktopError('path is not valid URL encoding', 400);
  }
  if (!attachmentService.isAttachmentFolder(folder) || !isSafePathSegment(filename)) {
    throw new LocalDesktopError('unsafe attachment path', 400);
  }
  const workspace = workspaceService.getActiveWorkspaceOrThrow(homeDir);
  const absolute = path.join(attachmentService.attachmentsDirPath(workspace.path, folder), filename);
  if (!fs.existsSync(absolute)) throw attachmentService.attachmentNotFoundError(folder, filename);
  return { opened: await openWithOs(absolute) };
}

// --- Run at login -------------------------------------------------------------

export interface LoginServiceState {
  available: boolean;
  installed: boolean;
  /** Why it isn't available (dev build, Electron, platform). */
  reason: string | null;
}

export function getLoginService(): LoginServiceState {
  requireLocalMode();
  const reason = loginServiceUnavailableReason();
  return { available: reason === null, installed: reason === null ? isLoginServiceInstalled() : false, reason };
}

/** The Settings toggle. Doesn't start or stop anything now: this server is
 * already running (it's answering this request), and stopping it would cut
 * the request off. It takes effect at the next login. */
export function setLoginService(enabled: unknown): LoginServiceState {
  requireLocalMode();
  if (typeof enabled !== 'boolean') throw new LocalDesktopError('enabled must be a boolean', 400);
  const reason = loginServiceUnavailableReason();
  if (reason) throw new LocalDesktopError(`Run at login isn't available: ${reason}`, 409);
  try {
    if (enabled) installLoginService(false);
    else uninstallLoginService(false);
  } catch (err) {
    throw new LocalDesktopError((err as Error).message, 500);
  }
  return getLoginService();
}
