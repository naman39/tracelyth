/**
 * Read contracts for the dashboard: traces, spans, incidents and the fact sheet.
 *
 * Everything inside span input, output, error and attributes came from an SDK and is
 * untrusted. The dashboard renders it as plain text only.
 */
import { z } from "zod";
import { analysisSchema } from "./analysis";

export const PAGE_LIMITS = { default: 50, max: 200 } as const;

const iso = z.string();
const llmMode = z.enum(["live", "scripted"]).nullable();

export const runStatusSchema = z.enum(["running", "ok", "error"]);
export const spanKindSchema = z.enum(["agent", "llm", "tool", "retrieval", "custom"]);
export const spanStatusSchema = z.enum(["ok", "error", "blocked"]);
export const guardDecisionSchema = z.enum(["allowed", "denied", "monitored"]);
export const severitySchema = z.enum(["low", "medium", "high", "critical"]);
export const incidentOutcomeSchema = z.enum(["blocked", "allowed_monitor"]);
export const incidentTypeSchema = z.enum(["restricted_tool", "restricted_resource"]);

export const traceSummarySchema = z.object({
  trace_id: z.string(),
  agent_name: z.string().nullable(),
  status: runStatusSchema,
  started_at: iso,
  ended_at: iso.nullable(),
  duration_ms: z.number().int().nullable(),
  span_count: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  incident_count: z.number().int(),
  blocked_count: z.number().int(),
  /** From the root span's `tracelyth.llm_mode` attribute; "scripted" means synthetic. */
  llm_mode: llmMode,
  environment: z.string().nullable(),
});
export type TraceSummary = z.infer<typeof traceSummarySchema>;

export const spanSchema = z.object({
  span_id: z.string(),
  parent_span_id: z.string().nullable(),
  name: z.string(),
  kind: spanKindSchema,
  status: spanStatusSchema,
  started_at: iso,
  ended_at: iso,
  duration_ms: z.number().int(),
  model: z.string().nullable(),
  tool_name: z.string().nullable(),
  input_tokens: z.number().int().nullable(),
  output_tokens: z.number().int().nullable(),
  guard_decision: guardDecisionSchema.nullable(),
  input: z.unknown(),
  output: z.unknown(),
  error: z.record(z.string(), z.unknown()).nullable(),
  attributes: z.record(z.string(), z.unknown()),
});
export type Span = z.infer<typeof spanSchema>;

export const incidentPolicySchema = z.object({
  id: z.uuid().nullable(),
  name: z.string(),
  type: z.string().nullable(),
  version: z.number().int().nullable(),
  mode: z.string().nullable(),
  rule: z.string().nullable(),
});

export const incidentSchema = z.object({
  id: z.uuid(),
  trace_id: z.string(),
  span_id: z.string(),
  severity: severitySchema,
  type: incidentTypeSchema,
  outcome: incidentOutcomeSchema,
  tool_name: z.string(),
  resource: z.string().nullable(),
  occurred_at: iso,
  policy: incidentPolicySchema,
  /** Built by the server from structured fields, never from client free text. */
  description: z.string(),
});
export type Incident = z.infer<typeof incidentSchema>;

export const pageSchema = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), next_cursor: z.string().nullable() });

export const traceDetailSchema = z.object({
  trace: traceSummarySchema.extend({ metadata: z.record(z.string(), z.unknown()) }),
  spans: z.array(spanSchema),
  incidents: z.array(incidentSchema),
});
export type TraceDetail = z.infer<typeof traceDetailSchema>;

/**
 * The four kinds of statement in a fact sheet. They are never blended:
 * - observed: recorded telemetry, as the SDK reported it
 * - violation: a policy matched (a confirmed policy violation)
 * - blocked: the SDK reported that it stopped the call
 * - inferred: a possible explanation drawn from the trace, not a confirmed fact
 */
export const factKindSchema = z.enum(["observed", "violation", "blocked", "inferred"]);
export type FactKind = z.infer<typeof factKindSchema>;

export const factSchema = z.object({
  kind: factKindSchema,
  statement: z.string(),
  span_ids: z.array(z.string()),
});
export type Fact = z.infer<typeof factSchema>;

export const incidentDetailSchema = z.object({
  incident: incidentSchema,
  trace: traceSummarySchema,
  facts: z.array(factSchema),
  /** The spans the facts and the write-up cite, so the page can name them without loading the trace. */
  spans: z.array(spanSchema),
  /** The latest AI write-up, if one was requested. AI-generated: never a fact. */
  analysis: analysisSchema.nullable(),
  /** Whether this server can produce AI write-ups at all. */
  analysis_available: z.boolean(),
});
export type IncidentDetail = z.infer<typeof incidentDetailSchema>;

export const traceListQuerySchema = z.object({
  status: runStatusSchema.optional(),
  has_incident: z.enum(["true", "false"]).optional(),
  agent: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMITS.max).default(PAGE_LIMITS.default),
});

export const incidentListQuerySchema = z.object({
  severity: severitySchema.optional(),
  outcome: incidentOutcomeSchema.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(PAGE_LIMITS.max).default(PAGE_LIMITS.default),
});

export const overviewSchema = z.object({
  traces: z.number().int(),
  errors: z.number().int(),
  incidents: z.number().int(),
  blocked: z.number().int(),
  input_tokens: z.number().int(),
  output_tokens: z.number().int(),
  last_trace_at: iso.nullable(),
});
export type Overview = z.infer<typeof overviewSchema>;
