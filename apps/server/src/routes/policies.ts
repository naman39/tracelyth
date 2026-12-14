import { createPolicyRequestSchema, updatePolicyRequestSchema } from "@tracelyth/shared";
import { Hono } from "hono";
import { z } from "zod";
import { createPolicy, listPolicies, updatePolicy } from "../domain/policies";
import { AppError } from "../lib/errors";
import type { AppEnv } from "../lib/http";
import { parseBody } from "../lib/validate";
import type { RouteContext } from "./context";

const uuid = z.uuid();

/** Mounted under /api/projects/:projectId/policies, after requireUser and requireProjectAccess. */
export function policyRoutes(ctx: RouteContext) {
  const router = new Hono<AppEnv>();

  router.get("/", async (c) => c.json({ data: await listPolicies(ctx.db, c.get("project").id) }));

  router.post("/", async (c) => {
    const body = await parseBody(c, createPolicyRequestSchema);
    return c.json(await createPolicy(ctx.db, c.get("project").id, body), 201);
  });

  router.patch("/:policyId", async (c) => {
    const policyId = c.req.param("policyId");
    if (!uuid.safeParse(policyId).success) throw new AppError("not_found", "Policy not found");
    const body = await parseBody(c, updatePolicyRequestSchema);
    return c.json(await updatePolicy(ctx.db, c.get("project").id, policyId, body));
  });

  return router;
}

/** Strong ETag for a project's policy revision. */
export function policyEtag(revision: number): string {
  return `"rev-${revision}"`;
}

/** True when an If-None-Match header names the current ETag (weak comparison, per RFC 9110). */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .includes(etag);
}
