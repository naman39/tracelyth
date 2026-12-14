import type { IngestBatch, IngestResponse, IngestSpan } from "@tracelyth/shared";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { securityIncidents, securityPolicies, spans, traces } from "../db/schema";

const MAX_INT = 2_147_483_647;

/** Timestamps further ahead than this are rejected: they would corrupt ordering and time filters. */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;

/** Returns paths of timestamps that lie too far in the future, for a validation error. */
export function futureTimestamps(batch: IngestBatch, now = Date.now()): string[] {
  const limit = now + MAX_CLOCK_SKEW_MS;
  const bad: string[] = [];
  batch.spans.forEach((span, i) => {
    if (Date.parse(span.start_time) > limit) bad.push(`spans.${i}.start_time`);
    if (Date.parse(span.end_time) > limit) bad.push(`spans.${i}.end_time`);
  });
  batch.incidents.forEach((incident, i) => {
    if (Date.parse(incident.occurred_at) > limit) bad.push(`incidents.${i}.occurred_at`);
  });
  return bad;
}

function guardAttributes(span: IngestSpan): Record<string, string | number | null> {
  if (!span.guard) return {};
  return {
    "tracelyth.guard.policy_id": span.guard.policy_id,
    "tracelyth.guard.policy_name": span.guard.policy_name,
    "tracelyth.guard.policy_version": span.guard.policy_version,
    "tracelyth.guard.rule": span.guard.rule,
  };
}

function idList(ids: string[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

/**
 * Stores one validated batch for `projectId` (taken from the API key, never the body).
 *
 * - Idempotent: spans are unique per (trace, span_id) and incidents per (project, incident_id);
 *   re-sent items are counted as duplicates and left unchanged.
 * - Order-tolerant: a trace row is created by whichever item arrives first; children may precede
 *   parents and incidents may precede their spans.
 * - Aggregates are recomputed from stored rows. Upserting the trace rows first locks them, so
 *   concurrent batches for the same trace serialise and never compute from a stale view.
 */
export async function ingestBatch(
  db: Database,
  projectId: string,
  batch: IngestBatch,
): Promise<IngestResponse> {
  return db.transaction(async (tx) => {
    // 1. Trace rows, in a fixed order so concurrent transactions lock them consistently.
    const earliest = new Map<string, number>();
    const note = (traceId: string, iso: string) => {
      const t = Date.parse(iso);
      const seen = earliest.get(traceId);
      if (seen === undefined || t < seen) earliest.set(traceId, t);
    };
    for (const span of batch.spans) note(span.trace_id, span.start_time);
    for (const incident of batch.incidents) note(incident.trace_id, incident.occurred_at);

    const traceIds = [...earliest.keys()].sort();
    const traceRows = await tx
      .insert(traces)
      .values(
        traceIds.map((traceId) => ({
          projectId,
          traceId,
          startedAt: new Date(earliest.get(traceId) ?? Date.now()),
        })),
      )
      .onConflictDoUpdate({
        target: [traces.projectId, traces.traceId],
        set: { startedAt: sql`least(${traces.startedAt}, excluded.started_at)` },
      })
      .returning({ id: traces.id, traceId: traces.traceId });
    const tracePk = new Map(traceRows.map((row) => [row.traceId, row.id]));
    const pkOf = (traceId: string) => {
      const pk = tracePk.get(traceId);
      if (!pk) throw new Error("trace row missing after upsert");
      return pk;
    };

    // 2. Spans. Immutable once stored: the first copy wins.
    let acceptedSpans = 0;
    if (batch.spans.length > 0) {
      const inserted = await tx
        .insert(spans)
        .values(
          batch.spans.map((span) => {
            const started = Date.parse(span.start_time);
            const ended = Date.parse(span.end_time);
            return {
              projectId,
              tracePk: pkOf(span.trace_id),
              spanId: span.span_id,
              parentSpanId: span.parent_span_id,
              name: span.name,
              kind: span.kind,
              status: span.status,
              // Stored from the original strings: a JS Date would drop the microseconds,
              // and fast steps would then tie and lose their order.
              startedAt: sql`${span.start_time}::timestamptz`,
              endedAt: sql`${span.end_time}::timestamptz`,
              durationMs: Math.min(MAX_INT, Math.max(0, Math.round(ended - started))),
              model: span.model,
              toolName: span.tool_name,
              inputTokens: span.usage?.input_tokens ?? null,
              outputTokens: span.usage?.output_tokens ?? null,
              guardDecision: span.guard?.decision ?? null,
              input: span.input ?? null,
              output: span.output ?? null,
              error: span.error,
              attributes: { ...span.attributes, ...guardAttributes(span) },
            };
          }),
        )
        .onConflictDoNothing({ target: [spans.tracePk, spans.spanId] })
        .returning({ id: spans.id });
      acceptedSpans = inserted.length;
    }

    // 3. Incidents. A policy ID is kept only if that policy belongs to this project.
    let acceptedIncidents = 0;
    if (batch.incidents.length > 0) {
      const claimed = [
        ...new Set(batch.incidents.flatMap((i) => (i.policy_id ? [i.policy_id] : []))),
      ];
      const owned = new Set(
        claimed.length === 0
          ? []
          : (
              await tx
                .select({ id: securityPolicies.id })
                .from(securityPolicies)
                .where(
                  and(
                    eq(securityPolicies.projectId, projectId),
                    inArray(securityPolicies.id, claimed),
                  ),
                )
            ).map((row) => row.id),
      );

      const inserted = await tx
        .insert(securityIncidents)
        .values(
          batch.incidents.map((incident) => ({
            projectId,
            clientIncidentId: incident.incident_id,
            tracePk: pkOf(incident.trace_id),
            spanId: incident.span_id,
            policyId:
              incident.policy_id && owned.has(incident.policy_id) ? incident.policy_id : null,
            policySnapshot: incident.policy_snapshot,
            severity: incident.severity,
            type: incident.type,
            toolName: incident.tool_name,
            resource: incident.resource,
            outcome: incident.outcome,
            evidence: incident.evidence as Record<string, unknown>,
            occurredAt: new Date(incident.occurred_at),
          })),
        )
        .onConflictDoNothing({
          target: [securityIncidents.projectId, securityIncidents.clientIncidentId],
        })
        .returning({ id: securityIncidents.id });
      acceptedIncidents = inserted.length;
    }

    // 4. Recompute aggregates for the touched traces from what is stored.
    const pks = idList(traceRows.map((row) => row.id));
    await tx.execute(sql`
      with agg as (
        select trace_pk,
               count(*)::int as span_count,
               min(started_at) as min_start,
               coalesce(sum(input_tokens), 0)::bigint as input_tokens,
               coalesce(sum(output_tokens), 0)::bigint as output_tokens,
               (count(*) filter (where status = 'blocked'))::int as blocked_count
        from spans where trace_pk in (${pks})
        group by trace_pk
      ),
      roots as (
        select distinct on (trace_pk) trace_pk, span_id, name, status, ended_at, duration_ms,
               attributes
        from spans where trace_pk in (${pks}) and parent_span_id is null
        order by trace_pk, started_at asc, span_id asc
      )
      update traces t set
        span_count = agg.span_count,
        started_at = least(t.started_at, agg.min_start),
        input_tokens = agg.input_tokens,
        output_tokens = agg.output_tokens,
        blocked_count = agg.blocked_count,
        root_span_id = roots.span_id,
        agent_name = coalesce(roots.name, t.agent_name),
        -- Trace metadata is the root span's attributes (for example tracelyth.llm_mode).
        metadata = coalesce(roots.attributes, t.metadata),
        status = case
          when roots.status is null then 'running'::run_status
          when roots.status = 'ok' then 'ok'::run_status
          else 'error'::run_status
        end,
        ended_at = roots.ended_at,
        duration_ms = roots.duration_ms,
        updated_at = now()
      from agg left join roots on roots.trace_pk = agg.trace_pk
      where t.id = agg.trace_pk`);
    await tx.execute(sql`
      update traces t set
        incident_count = (select count(*)::int from security_incidents i where i.trace_pk = t.id),
        updated_at = now()
      where t.id in (${pks})`);

    return {
      accepted: { spans: acceptedSpans, incidents: acceptedIncidents },
      duplicates: {
        spans: batch.spans.length - acceptedSpans,
        incidents: batch.incidents.length - acceptedIncidents,
      },
    };
  });
}
