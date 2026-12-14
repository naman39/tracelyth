import type { HealthResponse } from "@tracelyth/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { type AnalysisService, createAnalysisService } from "./domain/analysis/service";
import { AppError, errorBody } from "./lib/errors";
import {
  type AppEnv,
  accessLog,
  requestIdMiddleware,
  requireJson,
  requireSameOrigin,
} from "./lib/http";
import type { Logger } from "./lib/logger";
import { serveSpa } from "./lib/static";
import { authRoutes } from "./routes/auth";
import { createLimiters, type Limiters, type RouteConfig } from "./routes/context";
import { projectRoutes } from "./routes/projects";
import { v1Routes } from "./routes/v1";

export const INGEST_BODY_LIMIT_BYTES = 1024 * 1024;
export const API_BODY_LIMIT_BYTES = 64 * 1024;

export interface AppDeps {
  config: RouteConfig & Pick<Config, "WEB_DIST_DIR">;
  db: Database;
  logger: Logger;
  /** Defaults to fresh in-memory limiters; tests may pass tighter ones. */
  limiters?: Limiters;
  version: string;
  /** AI write-ups. Defaults to a service with no model, which refuses every request. */
  analysis?: AnalysisService;
  /** Resolves true when the database answers a trivial query. Must not throw. */
  checkDatabase: () => Promise<boolean>;
}

export function createApp(deps: AppDeps): Hono<AppEnv> {
  const { config, logger } = deps;
  const app = new Hono<AppEnv>();

  app.use("*", requestIdMiddleware);
  app.use("*", accessLog(logger));
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      crossOriginEmbedderPolicy: false,
    }),
  );

  const tooLarge = (limit: number) => () => {
    throw new AppError("payload_too_large", `Request body exceeds ${limit} bytes`);
  };
  app.use(
    "/v1/*",
    bodyLimit({ maxSize: INGEST_BODY_LIMIT_BYTES, onError: tooLarge(INGEST_BODY_LIMIT_BYTES) }),
  );
  app.use(
    "/api/*",
    bodyLimit({ maxSize: API_BODY_LIMIT_BYTES, onError: tooLarge(API_BODY_LIMIT_BYTES) }),
  );
  app.use("/v1/*", requireJson);
  app.use("/api/*", requireJson);

  app.get("/healthz", async (c) => {
    const databaseOk = await deps.checkDatabase();
    const body: HealthResponse = {
      status: databaseOk ? "ok" : "degraded",
      database: databaseOk ? "ok" : "unavailable",
      version: deps.version,
    };
    return c.json(body, databaseOk ? 200 : 503);
  });

  const routeContext = {
    db: deps.db,
    config,
    logger,
    limiters: deps.limiters ?? createLimiters(),
    analysis: deps.analysis ?? createAnalysisService({ db: deps.db, logger, model: null }),
  };
  app.use("/api/*", requireSameOrigin(config.APP_ORIGIN));
  app.route("/api/auth", authRoutes(routeContext));
  app.route("/api/projects", projectRoutes(routeContext));
  app.route("/v1", v1Routes(routeContext));

  if (config.WEB_DIST_DIR) {
    app.use("*", serveSpa(config.WEB_DIST_DIR));
  }

  app.notFound((c) => c.json(errorBody("not_found", "Not found", c.get("requestId")), 404));

  app.onError((error, c) => {
    const requestId = c.get("requestId") ?? "unknown";
    if (error instanceof AppError) {
      return c.json(errorBody(error.code, error.message, requestId, error.details), error.status);
    }
    logger.error("unhandled error", {
      request_id: requestId,
      error_name: error.name,
      error_message: error.message,
      stack: config.NODE_ENV === "production" ? undefined : error.stack,
    });
    return c.json(errorBody("internal", "Internal server error", requestId), 500);
  });

  return app;
}
