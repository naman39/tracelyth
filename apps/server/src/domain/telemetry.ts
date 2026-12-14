/** Read-side queries for the dashboard. Every query is scoped by project id. */
import type {
  Incident,
  IncidentDetail,
  incidentListQuerySchema,
  Overview,
  Span,
  TraceDetail,
  TraceSummary,
  traceListQuerySchema,
} from "@tracelyth/shared";
import { and, asc, desc, eq, gt, lt, or, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Database } from "../db/client";
import { securityIncidents, spans, traces } from "../db/schema";
import { AppError } from "../lib/errors";
import { buildFacts, describeIncident } from "./facts";

type TraceRow = typeof traces.$inferSelect;
type SpanRow = typeof spans.$inferSelect;
type IncidentRow = typeof securityIncidents.$inferSelect & { traceId: string };

// ---------------------------------------------------------------- cursors

/** Opaque cursor over (timestamp, id), newest first. */
export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

export function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || Number.isNaN(at.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new AppError("validation_failed", "Invalid cursor");
  }
  return { at, id };
}

// ---------------------------------------------------------------- mapping

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function toTraceSummary(row: TraceRow): TraceSummary {
  const mode = row.metadata["tracelyth.llm_mode"];
  return {
    trace_id: row.traceId,
    agent_name: row.agentName,
    status: row.status,
    started_at: row.startedAt.toISOString(),
    ended_at: row.endedAt?.toISOString() ?? null,
    duration_ms: row.durationMs,
    span_count: row.spanCount,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    incident_count: row.incidentCount,
    blocked_count: row.blockedCount,
    llm_mode: mode === "live" || mode === "scripted" ? mode : null,
    environment: text(row.metadata["tracelyth.environment"]),
  };
}

function toSpan(row: SpanRow): Span {
  return {
    span_id: row.spanId,
    parent_span_id: row.parentSpanId,
    name: row.name,
    kind: row.kind,
    status: row.status,
    started_at: row.startedAt.toISOString(),
    ended_at: row.endedAt.toISOString(),
    duration_ms: row.durationMs,
    model: row.model,
    tool_name: row.toolName,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    guard_decision: row.guardDecision,
    input: row.input ?? null,
    output: row.output ?? null,
    error: row.error ?? null,
    attributes: row.attributes,
  };
}

function toIncident(row: IncidentRow): Incident {
  const snapshot = row.policySnapshot;
  const version = snapshot.version;
  const base = {
    id: row.id,
    trace_id: row.traceId,
    span_id: row.spanId,
    severity: row.severity,
    type: row.type,
    outcome: row.outcome,
    tool_name: row.toolName,
    resource: row.resource,
    occurred_at: row.occurredAt.toISOString(),
    policy: {
      id: row.policyId,
      name: text(snapshot.name) ?? "unknown policy",
      type: text(snapshot.type),
      version: typeof version === "number" && Number.isInteger(version) ? version : null,
      mode: text(snapshot.mode),
      rule: text(snapshot.rule),
    },
  };
  return { ...base, description: describeIncident(base) };
}

// ---------------------------------------------------------------- traces

type TraceQuery = z.infer<typeof traceListQuerySchema>;

export async function listTraces(db: Database, projectId: string, query: TraceQuery) {
  const conditions: (SQL | undefined)[] = [eq(traces.projectId, projectId)];
  if (query.status) conditions.push(eq(traces.status, query.status));
  if (query.has_incident === "true") conditions.push(gt(traces.incidentCount, 0));
  if (query.has_incident === "false") conditions.push(eq(traces.incidentCount, 0));
  if (query.agent) conditions.push(eq(traces.agentName, query.agent));
  if (query.cursor) {
    const { at, id } = decodeCursor(query.cursor);
    conditions.push(or(lt(traces.startedAt, at), and(eq(traces.startedAt, at), lt(traces.id, id))));
  }
  const rows = await db
    .select()
    .from(traces)
    .where(and(...conditions))
    .orderBy(desc(traces.startedAt), desc(traces.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    data: page.map(toTraceSummary),
    next_cursor: rows.length > query.limit && last ? encodeCursor(last.startedAt, last.id) : null,
  };
}

async function findTrace(db: Database, projectId: string, traceId: string): Promise<TraceRow> {
  if (!/^[0-9a-f]{32}$/.test(traceId)) throw new AppError("not_found", "Trace not found");
  const [row] = await db
    .select()
    .from(traces)
    .where(and(eq(traces.projectId, projectId), eq(traces.traceId, traceId)))
    .limit(1);
  if (!row) throw new AppError("not_found", "Trace not found");
  return row;
}

async function traceSpans(db: Database, tracePk: string): Promise<Span[]> {
  const rows = await db
    .select()
    .from(spans)
    .where(eq(spans.tracePk, tracePk))
    .orderBy(asc(spans.startedAt), asc(spans.spanId));
  return rows.map(toSpan);
}

function incidentQuery(db: Database) {
  return db
    .select({ incident: securityIncidents, traceId: traces.traceId })
    .from(securityIncidents)
    .innerJoin(traces, eq(traces.id, securityIncidents.tracePk));
}

export async function getTrace(
  db: Database,
  projectId: string,
  traceId: string,
): Promise<TraceDetail> {
  const row = await findTrace(db, projectId, traceId);
  const [spanList, incidentRows] = await Promise.all([
    traceSpans(db, row.id),
    incidentQuery(db)
      .where(eq(securityIncidents.tracePk, row.id))
      .orderBy(asc(securityIncidents.occurredAt)),
  ]);
  return {
    trace: { ...toTraceSummary(row), metadata: row.metadata },
    spans: spanList,
    incidents: incidentRows.map((r) => toIncident({ ...r.incident, traceId: r.traceId })),
  };
}

// ---------------------------------------------------------------- incidents

type IncidentQuery = z.infer<typeof incidentListQuerySchema>;

export async function listIncidents(db: Database, projectId: string, query: IncidentQuery) {
  const conditions: (SQL | undefined)[] = [eq(securityIncidents.projectId, projectId)];
  if (query.severity) conditions.push(eq(securityIncidents.severity, query.severity));
  if (query.outcome) conditions.push(eq(securityIncidents.outcome, query.outcome));
  if (query.cursor) {
    const { at, id } = decodeCursor(query.cursor);
    conditions.push(
      or(
        lt(securityIncidents.occurredAt, at),
        and(eq(securityIncidents.occurredAt, at), lt(securityIncidents.id, id)),
      ),
    );
  }
  const rows = await incidentQuery(db)
    .where(and(...conditions))
    .orderBy(desc(securityIncidents.occurredAt), desc(securityIncidents.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    data: page.map((r) => toIncident({ ...r.incident, traceId: r.traceId })),
    next_cursor:
      rows.length > query.limit && last
        ? encodeCursor(last.incident.occurredAt, last.incident.id)
        : null,
  };
}

/** An incident with its trace, all the trace's spans and the fact sheet. Project-scoped. */
export async function loadIncidentContext(db: Database, projectId: string, incidentId: string) {
  const [found] = await incidentQuery(db)
    .where(and(eq(securityIncidents.projectId, projectId), eq(securityIncidents.id, incidentId)))
    .limit(1);
  if (!found) throw new AppError("not_found", "Incident not found");
  const incident = toIncident({ ...found.incident, traceId: found.traceId });
  const [traceRow] = await db
    .select()
    .from(traces)
    .where(eq(traces.id, found.incident.tracePk))
    .limit(1);
  if (!traceRow) throw new AppError("not_found", "Incident not found");
  const spanList = await traceSpans(db, traceRow.id);
  return { incident, traceRow, spans: spanList, facts: buildFacts(incident, spanList) };
}

/** Incident detail without the AI write-up, which the route adds. */
export async function getIncident(
  db: Database,
  projectId: string,
  incidentId: string,
  /** Further spans to include, such as those an AI write-up cites. */
  alsoCited: string[] = [],
): Promise<Omit<IncidentDetail, "analysis" | "analysis_available">> {
  const {
    incident,
    traceRow,
    spans: spanList,
    facts,
  } = await loadIncidentContext(db, projectId, incidentId);
  const cited = new Set([...facts.flatMap((f) => f.span_ids), ...alsoCited]);
  return {
    incident,
    trace: toTraceSummary(traceRow),
    facts,
    spans: spanList.filter((s) => cited.has(s.span_id)),
  };
}

// ---------------------------------------------------------------- overview

export async function getOverview(db: Database, projectId: string): Promise<Overview> {
  const [row] = await db
    .select({
      traces: sql<number>`count(*)::int`,
      errors: sql<number>`(count(*) filter (where ${traces.status} = 'error'))::int`,
      incidents: sql<number>`coalesce(sum(${traces.incidentCount}), 0)::int`,
      blocked: sql<number>`coalesce(sum(${traces.blockedCount}), 0)::int`,
      input_tokens: sql<number>`coalesce(sum(${traces.inputTokens}), 0)::bigint`,
      output_tokens: sql<number>`coalesce(sum(${traces.outputTokens}), 0)::bigint`,
      last_trace_at: sql<Date | null>`max(${traces.startedAt})`,
    })
    .from(traces)
    .where(eq(traces.projectId, projectId));
  const last = row?.last_trace_at ? new Date(row.last_trace_at) : null;
  return {
    traces: row?.traces ?? 0,
    errors: row?.errors ?? 0,
    incidents: row?.incidents ?? 0,
    blocked: row?.blocked ?? 0,
    input_tokens: Number(row?.input_tokens ?? 0),
    output_tokens: Number(row?.output_tokens ?? 0),
    last_trace_at: last ? last.toISOString() : null,
  };
}
