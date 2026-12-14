import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { findSessionUser } from "../domain/auth";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { enforceRateLimit } from "../lib/rate-limit";
import type { RouteContext } from "./context";

/** `__Host-` pins the cookie to this exact origin over HTTPS; local HTTP development cannot use it. */
export function sessionCookieName(config: RouteContext["config"]): string {
  return config.NODE_ENV === "production" ? "__Host-tl_session" : "tl_session";
}

export function setSessionCookie(c: Context, ctx: RouteContext, token: string, expiresAt: Date) {
  setCookie(c, sessionCookieName(ctx.config), token, {
    httpOnly: true,
    secure: ctx.config.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(c: Context, ctx: RouteContext) {
  deleteCookie(c, sessionCookieName(ctx.config), {
    path: "/",
    secure: ctx.config.NODE_ENV === "production",
  });
}

export function readSessionToken(c: Context, ctx: RouteContext): string | undefined {
  const token = getCookie(c, sessionCookieName(ctx.config));
  return token && token.length <= 128 ? token : undefined;
}

/** Rejects requests without a valid, unexpired session and exposes the user as `c.var.user`. */
export function requireUser(ctx: RouteContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = readSessionToken(c, ctx);
    const user = token ? await findSessionUser(ctx.db, token) : null;
    if (!user) throw new AppError("unauthorized", "Sign in required");
    enforceRateLimit(ctx.limiters.apiByUser, user.id, (name, value) => c.header(name, value));
    c.set("user", user);
    await next();
  };
}
