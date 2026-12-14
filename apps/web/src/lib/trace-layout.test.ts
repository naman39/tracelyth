import { describe, expect, test } from "bun:test";
import { type TraceDetail, traceDetailSchema } from "@tracelyth/shared";
import injection from "../../fixtures/trace-injection.json";
import { formatDuration, formatRelative, recordedText } from "./format";
import { matchPath } from "./router";
import { layoutTrace, replaySteps } from "./trace-layout";

const detail: TraceDetail = traceDetailSchema.parse(injection);

describe("layoutTrace on a recorded demo run", () => {
  const { rows } = layoutTrace(detail.spans);

  test("puts every span in the tree once, root first", () => {
    expect(rows).toHaveLength(detail.spans.length);
    expect(new Set(rows.map((r) => r.span.span_id)).size).toBe(detail.spans.length);
    expect(rows[0]?.span.kind).toBe("agent");
    expect(rows[0]?.depth).toBe(0);
    expect(rows.slice(1).every((r) => r.depth === 1)).toBe(true);
  });

  test("keeps bars inside the time range", () => {
    for (const row of rows) {
      expect(row.offset).toBeGreaterThanOrEqual(0);
      expect(row.offset + row.width).toBeLessThanOrEqual(1 + 1e-9);
      expect(row.width).toBeGreaterThan(0);
    }
  });

  test("includes the blocked call", () => {
    const blocked = rows.filter((r) => r.span.status === "blocked");
    expect(blocked.map((r) => r.span.tool_name)).toEqual(["read_internal_document"]);
  });

  test("replay follows start time", () => {
    const steps = replaySteps(detail.spans);
    const times = steps.map((s) => Date.parse(s.started_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe("layoutTrace on untrusted structure", () => {
  const base = detail.spans[1];
  if (!base) throw new Error("fixture has no spans");

  test("shows spans whose parent never arrived, flagged", () => {
    const { rows } = layoutTrace([{ ...base, parent_span_id: "ffffffffffffffff" }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.orphan).toBe(true);
  });

  test("survives a parent cycle without looping", () => {
    const a = { ...base, span_id: "a000000000000000", parent_span_id: "b000000000000000" };
    const b = { ...base, span_id: "b000000000000000", parent_span_id: "a000000000000000" };
    expect(layoutTrace([a, b]).rows).toHaveLength(2);
  });

  test("handles an empty trace", () => {
    expect(layoutTrace([]).rows).toEqual([]);
  });
});

describe("format", () => {
  test("durations", () => {
    expect(formatDuration(null)).toBe("–");
    expect(formatDuration(0.4)).toBe("<1 ms");
    expect(formatDuration(240)).toBe("240 ms");
    expect(formatDuration(1520)).toBe("1.52 s");
    expect(formatDuration(95_000)).toBe("1 min 35 s");
  });

  test("relative times", () => {
    const now = Date.parse("2026-12-14T12:00:00Z");
    expect(formatRelative("2026-12-14T11:59:30Z", now)).toBe("just now");
    expect(formatRelative("2026-12-14T11:45:00Z", now)).toBe("15 min ago");
    expect(formatRelative("2026-12-14T09:00:00Z", now)).toBe("3 h ago");
  });

  test("recorded values stay text", () => {
    expect(recordedText("<b>hi</b>")).toBe("<b>hi</b>");
    expect(recordedText({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(recordedText(null)).toBe("");
  });
});

describe("matchPath", () => {
  test("extracts parameters and rejects other shapes", () => {
    expect(matchPath("/p/:projectId/traces/:traceId", "/p/abc/traces/123")).toEqual({
      projectId: "abc",
      traceId: "123",
    });
    expect(matchPath("/p/:projectId/traces", "/p/abc/traces/123")).toBeNull();
    expect(matchPath("/p/:projectId/traces", "/p/abc/incidents")).toBeNull();
  });
});
