// Opens a file or folder with the OS's default app (milestone 41, local mode
// only): the server and the user share the machine there, so this does what
// Electron's `shell.openPath` did.

import { spawn } from 'node:child_process';

function openCommand(target: string): { command: string; args: string[] } {
  if (process.platform === 'darwin') return { command: 'open', args: [target] };
  // explorer.exe opens a folder in Explorer and a file with its default app.
  if (process.platform === 'win32') return { command: 'explorer.exe', args: [target] };
  return { command: 'xdg-open', args: [target] };
}

/** Resolves true when the OS accepted the request. Never rejects. */
export function openWithOs(target: string): Promise<boolean> {
  const { command, args } = openCommand(target);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    let child;
    try {
      child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    } catch {
      done(false);
      return;
    }
    child.once('error', () => done(false));
    if (process.platform === 'win32') {
      // explorer.exe exits 1 even on success, so its exit code says nothing.
      child.once('spawn', () => done(true));
      child.unref();
      return;
    }
    // xdg-open / open return once the handler has been launched.
    child.once('exit', (code) => done(code === 0));
    setTimeout(() => {
      child.unref();
      done(true);
    }, 10_000).unref();
  });
}
