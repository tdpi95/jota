// Desktop affordances without caring who provides them (milestone 41): the
// Electron preload bridge when running inside Electron, otherwise the local
// server's own routes (folder browser, open-in-OS) when it runs in local
// mode, otherwise nothing (a self-hosted server: these are hidden).
//
// `loadSystemInfo()` runs once in main.tsx before the first render, so the
// synchronous checks below (used inside click handlers that must decide
// whether to `preventDefault()` right away) already know the mode.

import * as api from '../api/client';
import { getJotaBridge } from './jotaBridge';

let systemInfo: api.SystemInfo | null = null;

export async function loadSystemInfo(): Promise<void> {
  try {
    systemInfo = await api.getSystemInfo();
  } catch {
    systemInfo = null;
  }
}

/** The local server can browse folders and open files in the OS. */
export function hasLocalFeatures(): boolean {
  return !getJotaBridge() && systemInfo?.localFeatures === true;
}

/** Something can open a workspace folder / attachment in the OS's own apps. */
export function canOpenInOs(): boolean {
  return getJotaBridge() !== null || hasLocalFeatures();
}

/** Resolves false (never rejects) when nothing could open it. */
export async function openWorkspaceFolder(path: string): Promise<boolean> {
  const bridge = getJotaBridge();
  if (bridge) return bridge.openWorkspaceFolder(path);
  if (!hasLocalFeatures()) return false;
  return api.openInOs('workspace', path).then(
    (r) => r.opened,
    () => false,
  );
}

export async function openAttachment(relPath: string): Promise<boolean> {
  const bridge = getJotaBridge();
  if (bridge) return bridge.openAttachment(relPath);
  if (!hasLocalFeatures()) return false;
  return api.openInOs('attachment', relPath).then(
    (r) => r.opened,
    () => false,
  );
}
