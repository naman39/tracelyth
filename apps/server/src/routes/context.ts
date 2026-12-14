import type { Config } from "../config";
import type { Database } from "../db/client";
import type { Logger } from "../lib/logger";
import { createRateLimiter, type RateLimiter } from "../lib/rate-limit";

export type RouteConfig = Pick<
  Config,
  "NODE_ENV" | "APP_ORIGIN" | "SIGNUP_INVITE_CODE" | "TRUST_PROXY" | "SESSION_TTL_HOURS"
>;

export interface Limiters {
  signupByIp: RateLimiter;
  loginByIp: RateLimiter;
  loginByEmail: RateLimiter;
  apiByUser: RateLimiter;
  ingestByIp: RateLimiter;
  ingestByKey: RateLimiter;
}

/** Everything a router needs. Limiters are per app instance so tests stay isolated. */
export interface RouteContext {
  db: Database;
  config: RouteConfig;
  logger: Logger;
  limiters: Limiters;
}

export function createLimiters(): Limiters {
  const minute = 60_000;
  return {
    signupByIp: createRateLimiter({ limit: 10, windowMs: 60 * minute }),
    loginByIp: createRateLimiter({ limit: 30, windowMs: 15 * minute }),
    loginByEmail: createRateLimiter({ limit: 10, windowMs: 15 * minute }),
    apiByUser: createRateLimiter({ limit: 600, windowMs: minute }),
    ingestByIp: createRateLimiter({ limit: 1200, windowMs: minute }),
    ingestByKey: createRateLimiter({ limit: 600, windowMs: minute }),
  };
}
