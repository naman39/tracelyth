import { loginRequestSchema, signupRequestSchema } from "@tracelyth/shared";
import { Hono } from "hono";
import { createSession, createUser, deleteSession, verifyCredentials } from "../domain/auth";
import { clientIp } from "../lib/client-ip";
import { safeEqual } from "../lib/crypto";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { enforceRateLimit } from "../lib/rate-limit";
import { isUniqueViolation, parseBody } from "../lib/validate";
import type { RouteContext } from "./context";
import { clearSessionCookie, readSessionToken, requireUser, setSessionCookie } from "./session";

export function authRoutes(ctx: RouteContext) {
  const router = new Hono<AppEnv>();
  const { db, config, limiters } = ctx;

  router.post("/signup", async (c) => {
    const setHeader = (name: string, value: string) => c.header(name, value);
    enforceRateLimit(limiters.signupByIp, clientIp(c, config.TRUST_PROXY), setHeader);
    const body = await parseBody(c, signupRequestSchema);

    if (!config.SIGNUP_INVITE_CODE) {
      throw new AppError("forbidden", "Sign-up is disabled on this server");
    }
    if (!safeEqual(body.invite_code, config.SIGNUP_INVITE_CODE)) {
      throw new AppError("forbidden", "Invalid invite code");
    }

    let user: Awaited<ReturnType<typeof createUser>>;
    try {
      user = await createUser(db, body.email, body.password);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("conflict", "An account with this email already exists");
      }
      throw error;
    }

    const session = await createSession(db, user.id, config.SESSION_TTL_HOURS);
    setSessionCookie(c, ctx, session.token, session.expiresAt);
    return c.json({ user }, 201);
  });

  router.post("/login", async (c) => {
    const setHeader = (name: string, value: string) => c.header(name, value);
    enforceRateLimit(limiters.loginByIp, clientIp(c, config.TRUST_PROXY), setHeader);
    const body = await parseBody(c, loginRequestSchema);
    enforceRateLimit(limiters.loginByEmail, body.email, setHeader);

    const user = await verifyCredentials(db, body.email, body.password);
    if (!user) throw new AppError("unauthorized", "Invalid email or password");

    const session = await createSession(db, user.id, config.SESSION_TTL_HOURS);
    setSessionCookie(c, ctx, session.token, session.expiresAt);
    return c.json({ user });
  });

  router.post("/logout", async (c) => {
    const token = readSessionToken(c, ctx);
    if (token) await deleteSession(db, token);
    clearSessionCookie(c, ctx);
    return c.body(null, 204);
  });

  router.get("/me", requireUser(ctx), (c) => c.json({ user: c.get("user") }));

  return router;
}
