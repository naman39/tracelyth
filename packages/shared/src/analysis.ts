/**
 * AI incident write-up (docs/plan/phase-0.md §13, layer 2). The write-up is AI-generated: it is
 * stored and shown as plain text, labelled as such, and never changes incident state.
 */
import { z } from "zod";

/** Bounds enforced on the model's output. Anything outside them is rejected, not trimmed. */
export const ANALYSIS_LIMITS = {
  summary: 1200,
  timelineItems: 20,
  observation: 400,
  cause: 800,
  evidence: 10,
  remediationItems: 6,
  action: 200,
  rationale: 400,
  caveatItems: 6,
  caveat: 300,
  spanId: 64,
} as const;

const L = ANALYSIS_LIMITS;
const text = (max: number) => z.string().trim().min(1).max(max);
const spanRef = z.string().trim().min(1).max(L.spanId);

/** What the model must return, with the bounds the server checks. */
export const analysisResultSchema = z.strictObject({
  summary: text(L.summary),
  timeline: z
    .array(z.strictObject({ span_id: spanRef, observation: text(L.observation) }))
    .max(L.timelineItems),
  likely_cause: z.strictObject({
    text: text(L.cause),
    evidence: z.array(spanRef).min(1).max(L.evidence),
  }),
  remediation: z
    .array(z.strictObject({ action: text(L.action), rationale: text(L.rationale) }))
    .max(L.remediationItems),
  caveats: z.array(text(L.caveat)).max(L.caveatItems),
});
export type AnalysisResult = z.infer<typeof analysisResultSchema>;

export const ANALYSIS_STATUSES = ["pending", "completed", "failed", "rejected"] as const;
export const analysisStatusSchema = z.enum(ANALYSIS_STATUSES);
export type AnalysisStatus = z.infer<typeof analysisStatusSchema>;

export const analysisSchema = z.object({
  id: z.uuid(),
  status: analysisStatusSchema,
  /** The model that answered, as the API reported it (it may be a fallback model). */
  model: z.string().nullable(),
  prompt_version: z.string(),
  result: analysisResultSchema.nullable(),
  /** Why it failed or was rejected, in words safe to show. */
  failure_reason: z.string().nullable(),
  input_tokens: z.number().int().nullable(),
  output_tokens: z.number().int().nullable(),
  created_at: z.string(),
  completed_at: z.string().nullable(),
});
export type Analysis = z.infer<typeof analysisSchema>;

export const analysisResponseSchema = z.object({ analysis: analysisSchema });
