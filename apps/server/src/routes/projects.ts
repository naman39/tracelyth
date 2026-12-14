import {
  type ApiKey,
  type CreatedApiKey,
  createApiKeyRequestSchema,
  createProjectRequestSchema,
  type Project,
} from "@tracelyth/shared";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { apiKeys, projects } from "../db/schema";
import { generateApiKey } from "../lib/crypto";
import { AppError } from "../lib/errors";
import type { AppEnv, AuthorisedProject } from "../lib/http";
import { parseBody } from "../lib/validate";
import type { RouteContext } from "./context";
import { policyRoutes } from "./policies";
import { requireUser } from "./session";
import { telemetryRoutes } from "./telemetry";

export const MAX_ACTIVE_KEYS_PER_PROJECT = 25;

const uuid = z.uuid();

function toProjectDto(row: AuthorisedProject): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    created_at: row.createdAt.toISOString(),
  };
}

type ApiKeyRow = typeof apiKeys.$inferSelect;
function toApiKeyDto(row: ApiKeyRow): ApiKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    created_at: row.createdAt.toISOString(),
    last_used_at: row.lastUsedAt?.toISOString() ?? null,
    revoked_at: row.revokedAt?.toISOString() ?? null,
  };
}

const projectColumns = {
  id: projects.id,
  name: projects.name,
  description: projects.description,
  createdAt: projects.createdAt,
};

/**
 * The single authorisation check for every project-scoped route. A project that does not
 * exist and one owned by someone else both return 404, so IDs reveal nothing.
 */
export function requireProjectAccess(ctx: RouteContext): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const projectId = c.req.param("projectId");
    if (!projectId || !uuid.safeParse(projectId).success) {
      throw new AppError("not_found", "Project not found");
    }
    const [project] = await ctx.db
      .select(projectColumns)
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, c.get("user").id)))
      .limit(1);
    if (!project) throw new AppError("not_found", "Project not found");
    c.set("project", project);
    await next();
  };
}

export function projectRoutes(ctx: RouteContext) {
  const { db } = ctx;
  const router = new Hono<AppEnv>();

  router.use("*", requireUser(ctx));
  router.use("/:projectId", requireProjectAccess(ctx));
  router.use("/:projectId/*", requireProjectAccess(ctx));
  router.route("/:projectId/policies", policyRoutes(ctx));
  router.route("/:projectId", telemetryRoutes(ctx));

  router.post("/", async (c) => {
    const body = await parseBody(c, createProjectRequestSchema);
    const [project] = await db
      .insert(projects)
      .values({
        ownerId: c.get("user").id,
        name: body.name,
        description: body.description ?? null,
      })
      .returning(projectColumns);
    if (!project) throw new Error("insert returned no row");
    return c.json(toProjectDto(project), 201);
  });

  router.get("/", async (c) => {
    const rows = await db
      .select(projectColumns)
      .from(projects)
      .where(eq(projects.ownerId, c.get("user").id))
      .orderBy(desc(projects.createdAt));
    return c.json({ data: rows.map(toProjectDto) });
  });

  router.get("/:projectId", (c) => c.json(toProjectDto(c.get("project"))));

  router.post("/:projectId/api-keys", async (c) => {
    const body = await parseBody(c, createApiKeyRequestSchema);
    const projectId = c.get("project").id;

    const [active] = await db
      .select({ n: count() })
      .from(apiKeys)
      .where(and(eq(apiKeys.projectId, projectId), isNull(apiKeys.revokedAt)));
    if ((active?.n ?? 0) >= MAX_ACTIVE_KEYS_PER_PROJECT) {
      throw new AppError(
        "conflict",
        `A project can have at most ${MAX_ACTIVE_KEYS_PER_PROJECT} active keys`,
      );
    }

    const generated = generateApiKey();
    const [row] = await db
      .insert(apiKeys)
      .values({
        projectId,
        name: body.name,
        prefix: generated.prefix,
        keyHash: generated.hash,
        createdBy: c.get("user").id,
      })
      .returning();
    if (!row) throw new Error("insert returned no row");

    c.header("Cache-Control", "no-store");
    const created: CreatedApiKey = { ...toApiKeyDto(row), key: generated.key };
    return c.json(created, 201);
  });

  router.get("/:projectId/api-keys", async (c) => {
    const rows = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.projectId, c.get("project").id))
      .orderBy(desc(apiKeys.createdAt));
    return c.json({ data: rows.map(toApiKeyDto) });
  });

  router.post("/:projectId/api-keys/:keyId/revoke", async (c) => {
    const keyId = c.req.param("keyId");
    if (!uuid.safeParse(keyId).success) throw new AppError("not_found", "API key not found");

    const [existing] = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, keyId), eq(apiKeys.projectId, c.get("project").id)))
      .limit(1);
    if (!existing) throw new AppError("not_found", "API key not found");
    if (existing.revokedAt) return c.json(toApiKeyDto(existing));

    const [revoked] = await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(eq(apiKeys.id, existing.id))
      .returning();
    return c.json(toApiKeyDto(revoked ?? existing));
  });

  return router;
}
