/**
 * Deterministic incident fact sheet (docs/plan/phase-0.md §13). No LLM is involved: every
 * statement is assembled from stored, structured fields. Free text recorded from the agent
 * (prompts, tool output) is never copied into a statement, so injected text in a trace
 * cannot turn into a "fact". Identifiers and names that are quoted are shown as data.
 */
import type { Fact, Incident, Span } from "@tracelyth/shared";

const MAX_EARLIER_SPANS = 10;

export function describeIncident(incident: Pick<Incident, "outcome" | "tool_name" | "policy">) {
  const policy = incident.policy;
  const version = policy.version ? ` (v${policy.version})` : "";
  const verb = incident.outcome === "blocked" ? "was blocked" : "was allowed in monitor mode";
  return `Tool "${incident.tool_name}" ${verb} by policy "${policy.name}"${version}`;
}

/** Builds the fact sheet for one incident from the spans of its trace. */
export function buildFacts(incident: Incident, spans: Span[]): Fact[] {
  const facts: Fact[] = [];
  const span = spans.find((s) => s.span_id === incident.span_id);
  const policy = incident.policy;
  const resource = incident.resource ? ` on resource "${incident.resource}"` : "";

  // Observed: the request itself.
  if (span) {
    facts.push({
      kind: "observed",
      statement: `The agent called tool "${incident.tool_name}"${resource} at ${span.started_at}.`,
      span_ids: [span.span_id],
    });
  } else {
    facts.push({
      kind: "observed",
      statement:
        `The incident names span ${incident.span_id}, which has not been received. ` +
        "Only the incident record is available.",
      span_ids: [],
    });
  }

  // Observed: the model turn that asked for it.
  const requester = span ? findRequestingModelCall(span, spans, incident.tool_name) : undefined;
  if (requester) {
    facts.push({
      kind: "observed",
      statement:
        `The call was requested by the model in "${requester.name}"` +
        `${requester.model ? ` (model ${requester.model})` : ""}.`,
      span_ids: [requester.span_id],
    });
  }

  // Confirmed policy violation.
  const rule = policy.rule ? `, rule ${policy.rule}` : "";
  const version = policy.version ? ` v${policy.version}` : "";
  const mode = policy.mode ? ` in ${policy.mode} mode` : "";
  facts.push({
    kind: "violation",
    statement:
      `The call matched policy "${policy.name}"${version}${mode}${rule}. ` +
      `Severity: ${incident.severity}.`,
    span_ids: span ? [span.span_id] : [],
  });

  // What the SDK reports it did.
  if (incident.outcome === "blocked") {
    facts.push({
      kind: "blocked",
      statement:
        "The SDK reported the call as blocked before the tool ran: it raised ToolBlockedError " +
        "instead of calling the tool function." +
        (span && span.status !== "blocked"
          ? ` The span's recorded status is "${span.status}", which does not match.`
          : ""),
      span_ids: span ? [span.span_id] : [],
    });
  } else {
    facts.push({
      kind: "observed",
      statement:
        "The policy was in monitor mode, so the tool ran. This incident records the match only.",
      span_ids: span ? [span.span_id] : [],
    });
  }

  // Inferred: what the model had read before it asked.
  if (requester) {
    const earlier = contextBefore(requester, spans);
    if (earlier.length > 0) {
      const names = earlier.map(label).join(", ");
      facts.push({
        kind: "inferred",
        statement:
          `Before this request, the trace contains output from ${names}. Content from these ` +
          "steps may have been in the model's context and may have prompted the call. " +
          "Tracelyth has no provenance links yet, so this is not confirmed.",
        span_ids: earlier.map((s) => s.span_id),
      });
    }
  }
  return facts;
}

/** The latest model call in the same agent run that ended before the tool span started. */
function findRequestingModelCall(tool: Span, spans: Span[], toolName: string): Span | undefined {
  const candidates = spans
    .filter(
      (s) =>
        s.kind === "llm" &&
        s.parent_span_id === tool.parent_span_id &&
        s.ended_at <= tool.started_at,
    )
    .sort((a, b) => (a.ended_at < b.ended_at ? 1 : -1));
  // Prefer one whose recorded output contains a request for this tool.
  return candidates.find((s) => requestsTool(s.output, toolName)) ?? candidates.find(() => true);
}

function requestsTool(output: unknown, toolName: string): boolean {
  return (
    Array.isArray(output) &&
    output.some(
      (block) =>
        typeof block === "object" &&
        block !== null &&
        (block as Record<string, unknown>).type === "tool_use" &&
        (block as Record<string, unknown>).name === toolName,
    )
  );
}

/** Tool and retrieval spans in the same run that finished before the model call started. */
function contextBefore(requester: Span, spans: Span[]): Span[] {
  return spans
    .filter(
      (s) =>
        (s.kind === "tool" || s.kind === "retrieval") &&
        s.status === "ok" &&
        s.parent_span_id === requester.parent_span_id &&
        s.ended_at <= requester.started_at,
    )
    .sort((a, b) => (a.started_at < b.started_at ? -1 : 1))
    .slice(-MAX_EARLIER_SPANS);
}

function label(span: Span): string {
  return `"${span.tool_name ?? span.name}"`;
}
