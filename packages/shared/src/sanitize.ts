/**
 * Defensive clean-up for untrusted JSON before schema validation:
 * - strips NUL characters from every string and object key (Postgres text/jsonb reject them),
 * - rejects documents that nest too deeply or contain too many nodes.
 * It never throws on hostile input; it reports a reason instead.
 */
export interface SanitizeLimits {
  maxDepth: number;
  maxNodes: number;
}

export type SanitizeResult =
  { ok: true; value: unknown } | { ok: false; reason: "too_deep" | "too_many_nodes" };

const NUL = "\u0000";

export function sanitizeJson(input: unknown, limits: SanitizeLimits): SanitizeResult {
  let nodes = 0;
  let failure: "too_deep" | "too_many_nodes" | null = null;

  const visit = (value: unknown, depth: number): unknown => {
    if (failure) return null;
    nodes += 1;
    if (nodes > limits.maxNodes) {
      failure = "too_many_nodes";
      return null;
    }
    if (typeof value === "string") return value.replaceAll(NUL, "");
    if (value === null || typeof value !== "object") return value;
    if (depth >= limits.maxDepth) {
      failure = "too_deep";
      return null;
    }
    if (Array.isArray(value)) return value.map((item) => visit(item, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key.replaceAll(NUL, "")] = visit(item, depth + 1);
    }
    return out;
  };

  const value = visit(input, 0);
  return failure ? { ok: false, reason: failure } : { ok: true, value };
}

/** Depth of a JSON value: scalars are 0, `{}` and `[]` are 1. */
export function jsonDepth(value: unknown): number {
  if (value === null || typeof value !== "object") return 0;
  const children = Array.isArray(value) ? value : Object.values(value);
  let max = 0;
  for (const child of children) {
    const d = jsonDepth(child);
    if (d > max) max = d;
  }
  return max + 1;
}

/** Longest string (value or key) anywhere inside a JSON value. */
export function longestString(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (value === null || typeof value !== "object") return 0;
  let max = 0;
  if (Array.isArray(value)) {
    for (const item of value) max = Math.max(max, longestString(item));
  } else {
    for (const [key, item] of Object.entries(value)) {
      max = Math.max(max, key.length, longestString(item));
    }
  }
  return max;
}
