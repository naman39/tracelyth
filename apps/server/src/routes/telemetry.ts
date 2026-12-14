import { incidentListQuerySchema, traceListQuerySchema } from "@tracelyth/shared";
import { Hono } from "hono";
import { z } from "zod";
import { getIncident, getOverview, getTrace, listIncidents, listTraces } from "../domain/telemetry";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { parseWith } from "../lib/validate";
import type { RouteContext } from "./context";

const uuid = z.uuid();

/** Read-only dashboard routes, mounted under /api/projects/:projectId after access checks. */
export function telemetryRoutes(ctx: RouteContext) {
  const router = new Hono<AppEnv>();

  router.get("/overview", async (c) => c.json(await getOverview(ctx.db, c.get("project").id)));

  router.get("/traces", async (c) => {
    const query = parseWith(traceListQuerySchema, c.req.query());
    return c.json(await listTraces(ctx.db, c.get("project").id, query));
  });

  router.get("/traces/:traceId", async (c) =>
    c.json(await getTrace(ctx.db, c.get("project").id, c.req.param("traceId"))),
  );

  router.get("/incidents", async (c) => {
    const query = parseWith(incidentListQuerySchema, c.req.query());
    return c.json(await listIncidents(ctx.db, c.get("project").id, query));
  });

  router.get("/incidents/:incidentId", async (c) => {
    const incidentId = c.req.param("incidentId");
    if (!uuid.safeParse(incidentId).success) throw new AppError("not_found", "Incident not found");
    return c.json(await getIncident(ctx.db, c.get("project").id, incidentId));
  });

  return router;
}
