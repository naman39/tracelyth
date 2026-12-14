import { describe, expect, test } from "bun:test";
import { INGEST_LIMITS, ingestBatchSchema } from "./ingest";
import { sanitizeJson } from "./sanitize";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

function span(overrides: Record<string, unknown> = {}) {
  return {
    trace_id: TRACE,
    span_id: "00f067aa0ba902b7",
    parent_span_id: null,
    name: "research_agent",
    kind: "agent",
    status: "ok",
    start_time: "2026-12-15T10:00:00.000Z",
    end_time: "2026-12-15T10:00:01.500Z",
    ...overrides,
  };
}

function incident(overrides: Record<string, unknown> = {}) {
  return {
    incident_id: "6f1c3a52-1f4e-4b8a-9d1e-0c2b3a4d5e6f",
    trace_id: TRACE,
    span_id: "00f067aa0ba902b7",
    policy_id: null,
    policy_snapshot: {
      name: "restricted-tools",
      type: "tool_access",
      version: 1,
      mode: "enforce",
      rule: "restricted_default_deny",
    },
    severity: "high",
    type: "restricted_tool",
    tool_name: "read_internal_document",
    outcome: "blocked",
    occurred_at: "2026-12-15T10:00:01.000Z",
    ...overrides,
  };
}

const sdk = { name: "tracelyth-python", version: "0.1.0" };

describe("ingest batch schema", () => {
  test("accepts a minimal valid batch and fills defaults", () => {
    const parsed = ingestBatchSchema.parse({ sdk, spans: [span()], incidents: [incident()] });
    expect(parsed.spans[0]?.attributes).toEqual({});
    expect(parsed.spans[0]?.usage).toBeNull();
    expect(parsed.incidents[0]?.evidence).toEqual({});
  });

  test("rejects an empty batch", () => {
    expect(ingestBatchSchema.safeParse({ sdk }).success).toBe(false);
  });

  test("rejects unknown fields, including an attempt to choose the project", () => {
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span()], project_id: "x" }).success).toBe(
      false,
    );
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span({ project_id: "x" })] }).success).toBe(
      false,
    );
  });

  test("rejects more spans than the limit", () => {
    const spans = Array.from({ length: INGEST_LIMITS.maxSpans + 1 }, () => span());
    expect(ingestBatchSchema.safeParse({ sdk, spans }).success).toBe(false);
  });

  test("rejects spans that end before they start", () => {
    const result = ingestBatchSchema.safeParse({
      sdk,
      spans: [span({ end_time: "2026-12-15T09:59:59.000Z" })],
    });
    expect(result.success).toBe(false);
  });

  test("rejects malformed IDs, kinds and timestamps", () => {
    for (const bad of [
      { trace_id: "nothex" },
      { span_id: "0000000000000000" },
      { kind: "shell" },
      { start_time: "yesterday" },
      { start_time: "2026-12-15 10:00:00" },
    ]) {
      expect(ingestBatchSchema.safeParse({ sdk, spans: [span(bad)] }).success).toBe(false);
    }
  });

  test("rejects input values nested deeper than the limit", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < INGEST_LIMITS.maxValueDepth + 1; i++) deep = { next: deep };
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span({ input: deep })] }).success).toBe(
      false,
    );
  });

  test("rejects oversized strings inside input values", () => {
    const input = { text: "x".repeat(INGEST_LIMITS.maxStringLength + 1) };
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span({ input })] }).success).toBe(false);
  });

  test("rejects nested objects as attribute values", () => {
    const attributes = { nested: { a: 1 } };
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span({ attributes })] }).success).toBe(false);
  });

  test("rejects too many attributes", () => {
    const attributes = Object.fromEntries(
      Array.from({ length: INGEST_LIMITS.maxAttributes + 1 }, (_, i) => [`k${i}`, i]),
    );
    expect(ingestBatchSchema.safeParse({ sdk, spans: [span({ attributes })] }).success).toBe(false);
  });

  test("rejects evidence that is not an object", () => {
    expect(
      ingestBatchSchema.safeParse({ sdk, incidents: [incident({ evidence: ["a"] })] }).success,
    ).toBe(false);
  });
});

describe("sanitizeJson", () => {
  const limits = { maxDepth: 16, maxNodes: 1000 };

  test("strips NUL characters from strings and keys", () => {
    const result = sanitizeJson({ "a\u0000b": ["x\u0000y", 1, true, null] }, limits);
    expect(result).toEqual({ ok: true, value: { ab: ["xy", 1, true, null] } });
  });

  test("reports documents that are too deep", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(sanitizeJson(deep, limits)).toEqual({ ok: false, reason: "too_deep" });
  });

  test("reports documents with too many nodes", () => {
    const wide = Array.from({ length: 2000 }, () => 1);
    expect(sanitizeJson(wide, limits)).toEqual({ ok: false, reason: "too_many_nodes" });
  });
});
