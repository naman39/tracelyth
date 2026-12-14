/**
 * Runs AI write-ups. A request stores a pending row and returns at once; the model call runs
 * in the background and records the outcome on that row. The only thing a write-up can ever
 * write is its own row in incident_analyses: incidents, policies and spans are never touched.
 */
import { type Analysis, analysisResultSchema } from "@tracelyth/shared";
import { and, desc, eq, lt } from "drizzle-orm";
import type { Database } from "../../db/client";
import { incidentAnalyses, securityIncidents } from "../../db/schema";
import { AppError } from "../../lib/errors";
import type { Logger } from "../../lib/logger";
import { loadIncidentContext } from "../telemetry";
import { type AnalysisModel, ModelError, type ModelUsage } from "./model";
import { buildPrompt, OUTPUT_SCHEMA, PROMPT_VERSION } from "./prompt";
import { validateAnalysis } from "./validate";

type AnalysisRow = typeof incidentAnalyses.$inferSelect;

export interface AnalysisService {
  /** False when no model is configured: requests are refused with 503. */
  readonly available: boolean;
  request(projectId: string, incidentId: string, userId: string): Promise<Analysis>;
  latest(projectId: string, incidentId: string): Promise<Analysis | null>;
  /** Resolves once no write-up is running. Used by tests and on shutdown. */
  idle(): Promise<void>;
}

export interface AnalysisServiceOptions {
  db: Database;
  logger: Logger;
  model: AnalysisModel | null;
  /** Write-ups running at once across the server; more are refused, to bound cost. */
  maxConcurrent?: number;
  /** The model call is aborted after this long. */
  timeoutMs?: number;
  /** A pending row older than this is treated as failed (for example after a restart). */
  staleMs?: number;
}

const STALE_REASON = "The write-up didn't finish, possibly because the server restarted.";

export function createAnalysisService(options: AnalysisServiceOptions): AnalysisService {
  const { db, logger, model } = options;
  const maxConcurrent = options.maxConcurrent ?? 3;
  const timeoutMs = options.timeoutMs ?? 180_000;
  const staleMs = options.staleMs ?? Math.max(timeoutMs + 60_000, 5 * 60_000);
  const running = new Set<Promise<void>>();

  const isStale = (row: AnalysisRow) =>
    row.status === "pending" && Date.now() - row.createdAt.getTime() > staleMs;

  function toAnalysis(row: AnalysisRow): Analysis {
    const stale = isStale(row);
    const result = row.result ? analysisResultSchema.safeParse(row.result) : null;
    return {
      id: row.id,
      status: stale ? "failed" : row.status,
      model: row.model,
      prompt_version: row.promptVersion,
      result: result?.success ? result.data : null,
      failure_reason: stale ? STALE_REASON : row.failureReason,
      input_tokens: row.inputTokens,
      output_tokens: row.outputTokens,
      created_at: row.createdAt.toISOString(),
      completed_at: row.completedAt?.toISOString() ?? null,
    };
  }

  async function finish(
    row: AnalysisRow,
    outcome: Pick<AnalysisRow, "status" | "failureReason"> &
      Partial<Pick<AnalysisRow, "result" | "evidenceSpanIds">>,
    usage: ModelUsage | null,
    startedAt: number,
  ) {
    await db
      .update(incidentAnalyses)
      .set({
        ...outcome,
        model: usage?.model ?? row.model,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        completedAt: new Date(),
      })
      .where(eq(incidentAnalyses.id, row.id));
    // Ids, status and counts only: never prompt or model text.
    logger.info("incident write-up finished", {
      analysis_id: row.id,
      incident_id: row.incidentId,
      status: outcome.status,
      model: usage?.model ?? row.model,
      input_tokens: usage?.inputTokens ?? null,
      output_tokens: usage?.outputTokens ?? null,
      duration_ms: Date.now() - startedAt,
    });
  }

  async function run(row: AnalysisRow, active: AnalysisModel) {
    const startedAt = Date.now();
    try {
      const context = await loadIncidentContext(db, row.projectId, row.incidentId);
      const prompt = buildPrompt(context.incident, context.facts, context.spans);
      const reply = await active.complete(
        { system: prompt.system, user: prompt.user, schema: OUTPUT_SCHEMA },
        AbortSignal.timeout(timeoutMs),
      );
      if (reply.kind === "refused") {
        await finish(
          row,
          { status: "failed", failureReason: "The model declined to write this incident up." },
          reply,
          startedAt,
        );
        return;
      }
      if (reply.kind === "truncated") {
        await finish(
          row,
          { status: "failed", failureReason: "The answer was cut off before it finished." },
          reply,
          startedAt,
        );
        return;
      }
      const checked = validateAnalysis(reply.text, prompt.spanIds);
      if (!checked.ok) {
        await finish(row, { status: "rejected", failureReason: checked.reason }, reply, startedAt);
        return;
      }
      await finish(
        row,
        {
          status: "completed",
          failureReason: null,
          result: checked.result,
          evidenceSpanIds: checked.evidenceSpanIds,
        },
        reply,
        startedAt,
      );
    } catch (error) {
      const reason =
        error instanceof ModelError ? error.message : "The write-up failed unexpectedly.";
      logger.warn("incident write-up failed", {
        analysis_id: row.id,
        error_name: error instanceof Error ? error.name : "unknown",
      });
      try {
        await finish(row, { status: "failed", failureReason: reason }, null, startedAt);
      } catch (dbError) {
        logger.error("could not record write-up failure", {
          analysis_id: row.id,
          error_name: dbError instanceof Error ? dbError.name : "unknown",
        });
      }
    }
  }

  return {
    available: model !== null,

    async request(projectId, incidentId, userId) {
      if (!model) {
        throw new AppError("unavailable", "AI write-ups aren't set up on this server.");
      }
      const [incident] = await db
        .select({ id: securityIncidents.id })
        .from(securityIncidents)
        .where(
          and(eq(securityIncidents.projectId, projectId), eq(securityIncidents.id, incidentId)),
        )
        .limit(1);
      if (!incident) throw new AppError("not_found", "Incident not found");
      if (running.size >= maxConcurrent) {
        throw new AppError(
          "unavailable",
          "Too many write-ups are running on this server. Try again in a minute.",
        );
      }

      // Pending rows that outlived any possible run are closed, freeing the one-pending slot.
      await db
        .update(incidentAnalyses)
        .set({ status: "failed", failureReason: STALE_REASON, completedAt: new Date() })
        .where(
          and(
            eq(incidentAnalyses.incidentId, incidentId),
            eq(incidentAnalyses.status, "pending"),
            lt(incidentAnalyses.createdAt, new Date(Date.now() - staleMs)),
          ),
        );

      let row: AnalysisRow | undefined;
      try {
        [row] = await db
          .insert(incidentAnalyses)
          .values({
            projectId,
            incidentId,
            status: "pending",
            model: model.id,
            promptVersion: PROMPT_VERSION,
            requestedBy: userId,
          })
          .returning();
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new AppError("conflict", "A write-up for this incident is already being written.");
        }
        throw error;
      }
      if (!row) throw new Error("insert returned no row");

      const task = run(row, model).finally(() => running.delete(task));
      running.add(task);
      return toAnalysis(row);
    },

    async latest(projectId, incidentId) {
      const [row] = await db
        .select()
        .from(incidentAnalyses)
        .where(
          and(
            eq(incidentAnalyses.projectId, projectId),
            eq(incidentAnalyses.incidentId, incidentId),
          ),
        )
        .orderBy(desc(incidentAnalyses.createdAt))
        .limit(1);
      return row ? toAnalysis(row) : null;
    },

    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}

function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === "23505") return true;
  }
  return false;
}
