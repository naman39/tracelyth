/**
 * Contract for POST /v1/ingest. See docs/plan/phase-0.md §10.
 * Every object is strict: unknown fields (including any attempt to name a project) are rejected.
 */
import { z } from "zod";
import { spanIdSchema, traceIdSchema } from "./ids";
import { jsonDepth, longestString } from "./sanitize";

export const INGEST_LIMITS = {
  maxSpans: 500,
  maxIncidents: 100,
  /** Longest string allowed anywhere in a payload field, after SDK truncation. */
  maxStringLength: 32 * 1024,
  /** Nesting allowed inside input, output and evidence values. */
  maxValueDepth: 8,
  maxAttributes: 64,
  maxAttributeKeyLength: 128,
  maxNameLength: 200,
  maxResourceLength: 1024,
  maxTokens: 100_000_000,
  /** Depth and node caps for the whole request body, checked before schema validation. */
  maxBodyDepth: 16,
  maxBodyNodes: 200_000,
} as const;

export const SPAN_KINDS = ["agent", "llm", "tool", "retrieval", "custom"] as const;
export const SPAN_STATUSES = ["ok", "error", "blocked"] as const;
export const GUARD_DECISIONS = ["allowed", "denied", "monitored"] as const;
export const POLICY_TYPES = ["tool_access", "resource_access"] as const;
export const ENFORCEMENT_MODES = ["enforce", "monitor"] as const;
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const INCIDENT_TYPES = ["restricted_tool", "restricted_resource"] as const;
export const INCIDENT_OUTCOMES = ["blocked", "allowed_monitor"] as const;

const name = z.string().min(1).max(INGEST_LIMITS.maxNameLength);
const timestamp = z.iso.datetime({ offset: true });

/** An arbitrary JSON value from untrusted telemetry, bounded in depth and string length. */
const boundedValue = z.unknown().superRefine((value, ctx) => {
  if (jsonDepth(value) > INGEST_LIMITS.maxValueDepth) {
    ctx.addIssue({ code: "custom", message: `nesting deeper than ${INGEST_LIMITS.maxValueDepth}` });
  }
  if (longestString(value) > INGEST_LIMITS.maxStringLength) {
    ctx.addIssue({
      code: "custom",
      message: `contains a string longer than ${INGEST_LIMITS.maxStringLength}`,
    });
  }
});

const attributeValue = z.union([
  z.string().max(INGEST_LIMITS.maxStringLength),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(1024), z.number(), z.boolean()])).max(64),
]);

const attributes = z
  .record(z.string().min(1).max(INGEST_LIMITS.maxAttributeKeyLength), attributeValue)
  .refine((obj) => Object.keys(obj).length <= INGEST_LIMITS.maxAttributes, {
    message: `at most ${INGEST_LIMITS.maxAttributes} attributes`,
  });

const tokenCount = z.number().int().min(0).max(INGEST_LIMITS.maxTokens);

export const ingestSpanSchema = z.strictObject({
  trace_id: traceIdSchema,
  span_id: spanIdSchema,
  parent_span_id: spanIdSchema.nullable(),
  name,
  kind: z.enum(SPAN_KINDS),
  status: z.enum(SPAN_STATUSES),
  start_time: timestamp,
  end_time: timestamp,
  model: name.nullable().default(null),
  tool_name: name.nullable().default(null),
  usage: z
    .strictObject({ input_tokens: tokenCount, output_tokens: tokenCount })
    .nullable()
    .default(null),
  input: boundedValue.default(null),
  output: boundedValue.default(null),
  error: z
    .strictObject({
      type: name,
      message: z.string().max(INGEST_LIMITS.maxStringLength),
    })
    .nullable()
    .default(null),
  guard: z
    .strictObject({
      decision: z.enum(GUARD_DECISIONS),
      policy_id: z.uuid().nullable(),
      policy_name: z.string().max(100).nullable(),
      policy_version: z.number().int().min(1).nullable(),
      rule: z.string().max(100).nullable(),
    })
    .nullable()
    .default(null),
  attributes: attributes.default({}),
});
export type IngestSpan = z.infer<typeof ingestSpanSchema>;

export const policySnapshotSchema = z.strictObject({
  name: z.string().min(1).max(100),
  type: z.enum(POLICY_TYPES),
  version: z.number().int().min(1),
  mode: z.enum(ENFORCEMENT_MODES),
  rule: z.string().max(100).nullable(),
});

export const ingestIncidentSchema = z.strictObject({
  incident_id: z.uuid(),
  trace_id: traceIdSchema,
  span_id: spanIdSchema,
  policy_id: z.uuid().nullable(),
  policy_snapshot: policySnapshotSchema,
  severity: z.enum(SEVERITIES),
  type: z.enum(INCIDENT_TYPES),
  tool_name: name,
  resource: z.string().max(INGEST_LIMITS.maxResourceLength).nullable().default(null),
  outcome: z.enum(INCIDENT_OUTCOMES),
  occurred_at: timestamp,
  evidence: boundedValue
    .refine((v) => v !== null && typeof v === "object" && !Array.isArray(v), {
      message: "must be an object",
    })
    .default({}),
});
export type IngestIncident = z.infer<typeof ingestIncidentSchema>;

export const ingestBatchSchema = z
  .strictObject({
    sdk: z.strictObject({ name: z.string().min(1).max(50), version: z.string().min(1).max(50) }),
    spans: z.array(ingestSpanSchema).max(INGEST_LIMITS.maxSpans).default([]),
    incidents: z.array(ingestIncidentSchema).max(INGEST_LIMITS.maxIncidents).default([]),
  })
  .refine((batch) => batch.spans.length + batch.incidents.length > 0, {
    message: "batch must contain at least one span or incident",
  })
  .superRefine((batch, ctx) => {
    batch.spans.forEach((span, index) => {
      if (Date.parse(span.end_time) < Date.parse(span.start_time)) {
        ctx.addIssue({
          code: "custom",
          path: ["spans", index, "end_time"],
          message: "end_time is before start_time",
        });
      }
    });
  });
export type IngestBatch = z.infer<typeof ingestBatchSchema>;

export const ingestResponseSchema = z.object({
  accepted: z.object({ spans: z.number().int(), incidents: z.number().int() }),
  duplicates: z.object({ spans: z.number().int(), incidents: z.number().int() }),
});
export type IngestResponse = z.infer<typeof ingestResponseSchema>;
