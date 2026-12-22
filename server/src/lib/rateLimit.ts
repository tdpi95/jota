// Counts failed attempts in memory (milestone 51). A restart clears it.

const WINDOW_MS = 15 * 60_000;
const attempts = new Map<string, { count: number; resetAt: number }>();

/** Counts one attempt against each key, before it's checked, so parallel
 * guesses can't slip past. Returns how many seconds to wait if any key is
 * over its limit, else null. */
export function countAttempt(limits: Record<string, number>, now = Date.now()): number | null {
  if (attempts.size > 10_000) for (const [key, entry] of attempts) if (entry.resetAt <= now) attempts.delete(key);
  let wait: number | null = null;
  for (const [key, limit] of Object.entries(limits)) {
    let entry = attempts.get(key);
    if (!entry || entry.resetAt <= now) attempts.set(key, (entry = { count: 0, resetAt: now + WINDOW_MS }));
    entry.count += 1;
    if (entry.count > limit) wait = Math.max(wait ?? 0, Math.ceil((entry.resetAt - now) / 1000));
  }
  return wait;
}

/** After a success: these keys start over, and the rest get theirs back. */
export function clearAttempts(clear: string[], refund: string[] = []): void {
  for (const key of clear) attempts.delete(key);
  for (const key of refund) {
    const entry = attempts.get(key);
    if (entry) entry.count = Math.max(0, entry.count - 1);
  }
}

/** Test-only. */
export function resetAttempts(): void {
  attempts.clear();
}
