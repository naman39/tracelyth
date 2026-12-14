import type { MiddlewareHandler } from "hono";
import { AppError } from "./errors";

export interface RateLimitResult {
  allowed: boolean;
  /** Seconds until the current window resets. */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, cost?: number): RateLimitResult;
  reset(key: string): void;
}

interface Window {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window counter held in memory. Correct for a single server instance only,
 * which is the documented MVP deployment. Memory is bounded by `maxKeys`: when full,
 * expired windows are swept and, failing that, the oldest entries are evicted.
 */
export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}): RateLimiter {
  const { limit, windowMs } = options;
  const maxKeys = options.maxKeys ?? 50_000;
  const now = options.now ?? Date.now;
  const windows = new Map<string, Window>();

  const makeRoom = (time: number) => {
    for (const [key, window] of windows) {
      if (window.resetAt <= time) windows.delete(key);
    }
    const excess = windows.size - maxKeys + 1;
    if (excess > 0) {
      let removed = 0;
      for (const key of windows.keys()) {
        windows.delete(key);
        if (++removed >= excess) break;
      }
    }
  };

  return {
    consume(key, cost = 1) {
      const time = now();
      let window = windows.get(key);
      if (!window || window.resetAt <= time) {
        if (!window && windows.size >= maxKeys) makeRoom(time);
        window = { count: 0, resetAt: time + windowMs };
        windows.set(key, window);
      }
      window.count += cost;
      const retryAfterSeconds = Math.max(1, Math.ceil((window.resetAt - time) / 1000));
      return { allowed: window.count <= limit, retryAfterSeconds };
    },
    reset(key) {
      windows.delete(key);
    },
  };
}

/** Throws a 429 AppError (with Retry-After) when the limiter refuses `key`. */
export function enforceRateLimit(
  limiter: RateLimiter,
  key: string,
  setHeader: (name: string, value: string) => void,
): void {
  const result = limiter.consume(key);
  if (!result.allowed) {
    setHeader("Retry-After", String(result.retryAfterSeconds));
    throw new AppError("rate_limited", "Too many requests, slow down");
  }
}

export function rateLimitMiddleware(
  limiter: RateLimiter,
  keyFor: (c: Parameters<MiddlewareHandler>[0]) => string,
): MiddlewareHandler {
  return async (c, next) => {
    enforceRateLimit(limiter, keyFor(c), (name, value) => c.header(name, value));
    await next();
  };
}
