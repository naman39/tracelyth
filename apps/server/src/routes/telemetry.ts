import { incidentListQuerySchema, traceListQuerySchema } from "@tracelyth/shared";
import { Hono } from "hono";
import { z } from "zod";
import { getIncident, getOverview, getTrace, listIncidents, listTraces } from "../domain/telemetry";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { enforceRateLimit } from "../lib/rate-limit";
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

  const incidentIdParam = (raw: string) => {
    if (!uuid.safeParse(raw).success) throw new AppError("not_found", "Incident not found");
    return raw;
  };

  router.get("/incidents/:incidentId", async (c) => {
    const projectId = c.get("project").id;
    const incidentId = incidentIdParam(c.req.param("incidentId"));
    const analysis = await ctx.analysis.latest(projectId, incidentId);
    const writeUpCites = analysis?.result
      ? [
          ...analysis.result.timeline.map((t) => t.span_id),
          ...analysis.result.likely_cause.evidence,
        ]
      : [];
    const detail = await getIncident(ctx.db, projectId, incidentId, writeUpCites);
    return c.json({ ...detail, analysis, analysis_available: ctx.analysis.available });
  });

  // Starts an AI write-up. It runs in the background; poll the incident for the outcome.
  // The write-up is stored on its own row and never changes the incident.
  router.post("/incidents/:incidentId/analyses", async (c) => {
    const incidentId = incidentIdParam(c.req.param("incidentId"));
    enforceRateLimit(ctx.limiters.analysesByUser, c.get("user").id, (name, value) =>
      c.header(name, value),
    );
    const analysis = await ctx.analysis.request(c.get("project").id, incidentId, c.get("user").id);
    return c.json({ analysis }, 202);
  });

  return router;
}
