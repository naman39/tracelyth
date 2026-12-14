/**
 * Checks the model's answer before anything is stored. A write-up that is not valid JSON,
 * breaks the schema or its bounds, or cites a span the model was not shown is rejected
 * whole: the page then shows only the fact sheet.
 */
import { type AnalysisResult, analysisResultSchema } from "@tracelyth/shared";

export type ValidationOutcome =
  { ok: true; result: AnalysisResult; evidenceSpanIds: string[] } | { ok: false; reason: string };

// Control characters other than tab and newline have no place in a plain-text write-up.
// Written as escapes in a string so no invisible character appears in the source.
// biome-ignore lint/complexity/useRegexLiterals: a literal would be rewritten with raw characters
const CONTROL = new RegExp(
  "[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u202a-\\u202e\\u2066-\\u2069]",
  "g",
);

function clean(value: unknown): unknown {
  if (typeof value === "string") return value.replace(CONTROL, "");
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
  }
  return value;
}

export function validateAnalysis(text: string, allowedSpanIds: Set<string>): ValidationOutcome {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "The answer was not valid JSON." };
  }
  const parsed = analysisResultSchema.safeParse(clean(raw));
  if (!parsed.success) {
    const where = [...new Set(parsed.error.issues.map((i) => i.path.join(".") || "(root)"))];
    return {
      ok: false,
      reason: `The answer did not match the expected shape or limits (${where.slice(0, 5).join(", ")}).`,
    };
  }
  const result = parsed.data;
  const cited = [...result.timeline.map((t) => t.span_id), ...result.likely_cause.evidence];
  const unknown = cited.filter((id) => !allowedSpanIds.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: `The answer cited ${unknown.length} step${unknown.length === 1 ? "" : "s"} that ${unknown.length === 1 ? "was" : "were"} not in the material it was given.`,
    };
  }
  return { ok: true, result, evidenceSpanIds: [...new Set(cited)] };
}
