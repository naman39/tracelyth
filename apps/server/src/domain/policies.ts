import {
  type CreatePolicyRequest,
  POLICY_CONFIG_SCHEMAS,
  POLICY_LIMITS,
  type PoliciesResponse,
  type Policy,
  type UpdatePolicyRequest,
} from "@tracelyth/shared";
import { and, asc, count, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { projects, securityPolicies } from "../db/schema";
import { AppError } from "../lib/errors";
import { issueDetails, isUniqueViolation } from "../lib/validate";

type PolicyRow = typeof securityPolicies.$inferSelect;

export function toPolicyDto(row: PolicyRow): Policy {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    mode: row.mode,
    enabled: row.enabled,
    version: row.version,
    config: row.config,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function bumpRevision(tx: Tx, projectId: string): Promise<void> {
  await tx
    .update(projects)
    .set({ policyRevision: sql`${projects.policyRevision} + 1` })
    .where(eq(projects.id, projectId));
}

export async function listPolicies(db: Database, projectId: string): Promise<Policy[]> {
  const rows = await db
    .select()
    .from(securityPolicies)
    .where(eq(securityPolicies.projectId, projectId))
    .orderBy(asc(securityPolicies.name));
  return rows.map(toPolicyDto);
}

export async function createPolicy(
  db: Database,
  projectId: string,
  body: CreatePolicyRequest,
): Promise<Policy> {
  try {
    return await db.transaction(async (tx) => {
      // Serialise policy writes per project so the limit and the revision stay consistent.
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, projectId))
        .for("update");
      const [existing] = await tx
        .select({ n: count() })
        .from(securityPolicies)
        .where(eq(securityPolicies.projectId, projectId));
      if ((existing?.n ?? 0) >= POLICY_LIMITS.maxPoliciesPerProject) {
        throw new AppError(
          "conflict",
          `A project can have at most ${POLICY_LIMITS.maxPoliciesPerProject} policies`,
        );
      }
      const [row] = await tx
        .insert(securityPolicies)
        .values({
          projectId,
          name: body.name,
          type: body.type,
          mode: body.mode,
          enabled: body.enabled,
          config: body.config,
        })
        .returning();
      if (!row) throw new Error("insert returned no row");
      await bumpRevision(tx, projectId);
      return toPolicyDto(row);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError("conflict", "A policy with this name already exists in the project");
    }
    throw error;
  }
}

export async function updatePolicy(
  db: Database,
  projectId: string,
  policyId: string,
  body: UpdatePolicyRequest,
): Promise<Policy> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    const [current] = await tx
      .select()
      .from(securityPolicies)
      .where(and(eq(securityPolicies.id, policyId), eq(securityPolicies.projectId, projectId)))
      .limit(1);
    if (!current) throw new AppError("not_found", "Policy not found");

    let config = current.config;
    if (body.config !== undefined) {
      const parsed = POLICY_CONFIG_SCHEMAS[current.type].safeParse(body.config);
      if (!parsed.success) {
        throw new AppError(
          "validation_failed",
          "Request failed validation",
          issueDetails(parsed.error).map((d) => ({ ...d, path: `config.${d.path}` })),
        );
      }
      config = parsed.data;
    }
    const enabled = body.enabled ?? current.enabled;
    const mode = body.mode ?? current.mode;

    // Configs always come from the same Zod schema, so key order is stable.
    const changed =
      enabled !== current.enabled ||
      mode !== current.mode ||
      JSON.stringify(config) !== JSON.stringify(current.config);
    if (!changed) return toPolicyDto(current);

    const [row] = await tx
      .update(securityPolicies)
      .set({ enabled, mode, config, version: sql`${securityPolicies.version} + 1` })
      .where(eq(securityPolicies.id, current.id))
      .returning();
    if (!row) throw new Error("update returned no row");
    await bumpRevision(tx, projectId);
    return toPolicyDto(row);
  });
}

/** What GET /v1/policies serves: the enabled policies and the revision, read consistently. */
export async function policiesForSdk(db: Database, projectId: string): Promise<PoliciesResponse> {
  return db.transaction(
    async (tx) => {
      const [project] = await tx
        .select({ revision: projects.policyRevision })
        .from(projects)
        .where(eq(projects.id, projectId))
        .limit(1);
      const rows = await tx
        .select()
        .from(securityPolicies)
        .where(and(eq(securityPolicies.projectId, projectId), eq(securityPolicies.enabled, true)))
        .orderBy(asc(securityPolicies.name));
      return {
        revision: project?.revision ?? 0,
        policies: rows.map((row) => ({
          id: row.id,
          name: row.name,
          type: row.type,
          mode: row.mode,
          version: row.version,
          config: row.config,
        })),
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
