/** Who is signed in (milestone 51). `loadAuth()` runs first in main.tsx, so
 * the rest can ask synchronously. Local mode has no accounts. */

import * as api from '../api/client';

let status: api.AuthStatus | null = null;

export async function loadAuth(): Promise<api.AuthStatus | null> {
  try {
    status = await api.getAuthStatus();
  } catch {
    status = null; // the pages show their own errors
  }
  return status;
}

export function getAuth(): api.AuthStatus | null {
  return status;
}

export function isServerMode(): boolean {
  return status?.mode === 'server';
}

/** Everything a browser keeps for this person, before another may use it. */
export function forgetBrowserState(): void {
  try {
    sessionStorage.clear();
    localStorage.clear();
  } catch {
    /* storage blocked: nothing was kept */
  }
}
