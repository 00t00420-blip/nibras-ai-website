/**
 * Sliding-window rate limiter, kept in memory.
 *
 * On serverless hosting each warm function instance has its own memory, so this
 * limiter is a best-effort second layer: it stops bursts that land on the same
 * instance. The durable, platform-wide limit is declared in
 * `netlify/functions/chat.mts` and enforced by Netlify before the code runs.
 */

const MAX_TRACKED_CLIENTS = 10_000;

/** Request timestamps per client key, oldest first. */
const history = new Map<string, number[]>();

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the next request would be accepted (0 when allowed). */
  retryAfter: number;
}

export function takeRateLimitToken(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): RateLimitResult {
  const windowStart = now - windowMs;
  const recent = (history.get(key) ?? []).filter((time) => time > windowStart);

  if (recent.length >= limit) {
    history.set(key, recent);
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
  }

  recent.push(now);
  history.set(key, recent);
  if (history.size > MAX_TRACKED_CLIENTS) forgetIdleClients(windowStart);
  return { allowed: true, retryAfter: 0 };
}

function forgetIdleClients(windowStart: number): void {
  for (const [key, times] of history) {
    if (times.length === 0 || times[times.length - 1] <= windowStart) history.delete(key);
  }
  // Still too many active clients: start over rather than grow without bound.
  if (history.size > MAX_TRACKED_CLIENTS) history.clear();
}
