/** Turns a trace's flat span list into waterfall rows and replay steps. Pure; tested. */
import type { Span } from "@tracelyth/shared";

export type Row = {
  span: Span;
  depth: number;
  /** Offset and width as fractions of the trace's time range, for the waterfall bar. */
  offset: number;
  width: number;
  /** The parent is named but was never received. */
  orphan: boolean;
};

const MIN_WIDTH = 0.004;
/**
 * Start-time order. Ties keep the server's order (the sort is stable): the server sorts by
 * microsecond timestamps, while these strings carry only milliseconds.
 */
const byStart = (a: Span, b: Span) =>
  a.started_at === b.started_at ? 0 : a.started_at < b.started_at ? -1 : 1;

export function layoutTrace(spans: Span[]): { rows: Row[]; start: number; total: number } {
  if (spans.length === 0) return { rows: [], start: 0, total: 0 };
  const start = Math.min(...spans.map((s) => Date.parse(s.started_at)));
  const end = Math.max(...spans.map((s) => Date.parse(s.ended_at)));
  const total = Math.max(end - start, 1);

  const ids = new Set(spans.map((s) => s.span_id));
  const children = new Map<string | null, Span[]>();
  for (const span of spans) {
    const parent = span.parent_span_id && ids.has(span.parent_span_id) ? span.parent_span_id : null;
    const list = children.get(parent) ?? [];
    list.push(span);
    children.set(parent, list);
  }

  const rows: Row[] = [];
  const seen = new Set<string>();
  const visit = (span: Span, depth: number) => {
    if (seen.has(span.span_id)) return; // guards against cycles in untrusted data
    seen.add(span.span_id);
    const offset = (Date.parse(span.started_at) - start) / total;
    rows.push({
      span,
      depth,
      offset,
      width: Math.min(Math.max(span.duration_ms / total, MIN_WIDTH), 1 - offset || MIN_WIDTH),
      orphan: span.parent_span_id !== null && !ids.has(span.parent_span_id),
    });
    for (const child of (children.get(span.span_id) ?? []).sort(byStart)) visit(child, depth + 1);
  };
  for (const root of (children.get(null) ?? []).sort(byStart)) visit(root, 0);
  // Anything left belongs to a cycle; show it flat rather than drop it.
  for (const span of [...spans].sort(byStart)) visit(span, 0);
  return { rows, start, total };
}

/** Replay order: every span by start time, the order things happened. */
export function replaySteps(spans: Span[]): Span[] {
  return [...spans].sort(byStart);
}
