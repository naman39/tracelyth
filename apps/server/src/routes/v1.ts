import { INGEST_LIMITS, ingestBatchSchema, sanitizeJson } from "@tracelyth/shared";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { apiKeys } from "../db/schema";
import { futureTimestamps, ingestBatch } from "../domain/ingest";
import { policiesForSdk } from "../domain/policies";
import { clientIp } from "../lib/client-ip";
import { hashPresentedApiKey } from "../lib/crypto";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { enforceRateLimit } from "../lib/rate-limit";
import { parseWith, readJson } from "../lib/validate";
import type { RouteContext } from "./context";
import { etagMatches, policyEtag } from "./policies";

const INVALID_KEY = "Missing or invalid API key";

/**
 * Authenticates `Authorization: Bearer tlk_...` and exposes `c.var.apiKey`. The project for
 * everything downstream comes only from here. Every failure gets the same response.
 */
export function requireApiKey(ctx: RouteContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^Bearer ([^\s]{1,200})$/.exec(header);
    const hash = match?.[1] ? hashPresentedApiKey(match[1]) : null;
    if (!hash) throw new AppError("unauthorized", INVALID_KEY);

    const [key] = await ctx.db
      .select({ id: apiKeys.id, projectId: apiKeys.projectId })
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, hash), isNull(apiKeys.revokedAt)))
      .limit(1);
    if (!key) throw new AppError("unauthorized", INVALID_KEY);

    enforceRateLimit(ctx.limiters.ingestByKey, key.id, (name, value) => c.header(name, value));

    // Record usage at most once a minute per key to avoid a write on every request.
    await ctx.db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(
        and(
          eq(apiKeys.id, key.id),
          or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, sql`now() - interval '1 minute'`)),
        ),
      );

    c.set("apiKey", key);
    await next();
  };
}

export function v1Routes(ctx: RouteContext) {
  const router = new Hono<AppEnv>();

  router.use("*", async (c, next) => {
    enforceRateLimit(ctx.limiters.ingestByIp, clientIp(c, ctx.config.TRUST_PROXY), (name, value) =>
      c.header(name, value),
    );
    await next();
  });
  router.use("*", requireApiKey(ctx));

  router.post("/ingest", async (c) => {
    const sanitized = sanitizeJson(await readJson(c), {
      maxDepth: INGEST_LIMITS.maxBodyDepth,
      maxNodes: INGEST_LIMITS.maxBodyNodes,
    });
    if (!sanitized.ok) {
      throw new AppError("validation_failed", `Request body rejected: ${sanitized.reason}`);
    }
    const batch = parseWith(ingestBatchSchema, sanitized.value);

    const future = futureTimestamps(batch);
    if (future.length > 0) {
      throw new AppError(
        "validation_failed",
        "Timestamps are too far in the future",
        future.slice(0, 20).map((path) => ({ path, message: "more than 5 minutes ahead" })),
      );
    }

    return c.json(await ingestBatch(ctx.db, c.get("apiKey").projectId, batch));
  });

  /** Enabled policies for the key's project. Supports If-None-Match, answering 304. */
  router.get("/policies", async (c) => {
    const result = await policiesForSdk(ctx.db, c.get("apiKey").projectId);
    const etag = policyEtag(result.revision);
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (etagMatches(c.req.header("if-none-match"), etag)) return c.body(null, 304);
    return c.json(result);
  });

  return router;
}
