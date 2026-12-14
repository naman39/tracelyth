import type { MiddlewareHandler } from "hono";
import { AppError } from "./errors";
import type { Logger } from "./logger";

export interface SessionUser {
  id: string;
  email: string;
}

export interface AuthorisedProject {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
}

export interface AuthenticatedKey {
  id: string;
  projectId: string;
}

export type AppEnv = {
  Variables: {
    requestId: string;
    user: SessionUser;
    project: AuthorisedProject;
    apiKey: AuthenticatedKey;
  };
};

/**
 * Always generates the request ID server-side. Client-supplied IDs are ignored
 * so they cannot be used to forge or inject log correlation values.
 */
export const requestIdMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const id = crypto.randomUUID();
  c.set("requestId", id);
  c.header("X-Request-Id", id);
  await next();
};

/** One log line per request: method, path without query string, status, duration. Never bodies or headers. */
export function accessLog(logger: Logger): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const started = performance.now();
    await next();
    logger.info("request", {
      request_id: c.get("requestId"),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      duration_ms: Math.round(performance.now() - started),
    });
  };
}

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Rejects write requests whose body is not declared as JSON. */
export const requireJson: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (METHODS_WITH_BODY.has(c.req.method)) {
    const type = c.req.header("content-type") ?? "";
    const hasBody = (c.req.header("content-length") ?? "0") !== "0" || type !== "";
    if (hasBody && !/^application\/json\s*(;|$)/i.test(type)) {
      throw new AppError("unsupported_media_type", "Content-Type must be application/json");
    }
  }
  await next();
};

/**
 * CSRF defence for cookie-authenticated routes: state-changing requests must carry an
 * Origin header equal to the dashboard's origin. Complements SameSite=Lax cookies.
 */
export function requireSameOrigin(appOrigin: string | undefined): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!SAFE_METHODS.has(c.req.method)) {
      const expected = appOrigin ?? new URL(c.req.url).origin;
      if (c.req.header("origin") !== expected) {
        throw new AppError("forbidden", "Cross-origin request rejected");
      }
    }
    await next();
  };
}
