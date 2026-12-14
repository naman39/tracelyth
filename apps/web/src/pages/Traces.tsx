import {
  overviewSchema,
  pageSchema,
  type TraceSummary,
  traceSummarySchema,
} from "@tracelyth/shared";
import { useState } from "react";
import {
  Button,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  ScriptedLabel,
  Status,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatCount, formatDuration, formatRelative, formatTime, shortId } from "@/lib/format";
import { Link, navigate, useLocation } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

const tracePage = pageSchema(traceSummarySchema);

const FILTERS = [
  { label: "All runs", query: "" },
  { label: "With incidents", query: "has_incident=true" },
  { label: "Failed", query: "status=error" },
] as const;

export function TracesPage({ projectId }: { projectId: string }) {
  const { search } = useLocation();
  const filter = FILTERS.find((f) => f.query && search.toString() === f.query) ?? FILTERS[0];
  const base = `/api/projects/${projectId}`;

  const overview = useResource(`overview:${projectId}`, (signal) =>
    api.get(`${base}/overview`, overviewSchema, signal),
  );
  const first = useResource(`traces:${projectId}:${filter.query}`, (signal) =>
    api.get(`${base}/traces?${filter.query}`, tracePage, signal),
  );
  const [more, setMore] = useState<{ key: string; rows: TraceSummary[]; cursor: string | null }>();
  const [loadingMore, setLoadingMore] = useState(false);
  const key = `${projectId}:${filter.query}`;
  const extra = more?.key === key ? more : undefined;

  async function loadMore() {
    const cursor = extra ? extra.cursor : first.data?.next_cursor;
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams(filter.query);
      params.set("cursor", cursor);
      const page = await api.get(`${base}/traces?${params}`, tracePage);
      setMore({ key, rows: [...(extra?.rows ?? []), ...page.data], cursor: page.next_cursor });
    } finally {
      setLoadingMore(false);
    }
  }

  const rows = [...(first.data?.data ?? []), ...(extra?.rows ?? [])];
  const nextCursor = extra ? extra.cursor : first.data?.next_cursor;

  return (
    <>
      <PageHeader title="Traces" />
      {overview.state === "ready" && overview.data.traces > 0 && (
        <dl className="mb-8 grid grid-cols-2 gap-x-8 gap-y-4 sm:flex sm:flex-wrap">
          <Stat label="Runs" value={formatCount(overview.data.traces)} />
          <Stat label="Failed" value={formatCount(overview.data.errors)} />
          <Stat
            label="Blocked calls"
            value={formatCount(overview.data.blocked)}
            tape={overview.data.blocked > 0}
          />
          <Stat label="Incidents" value={formatCount(overview.data.incidents)} />
          <Stat
            label="Tokens in / out"
            value={`${formatCount(overview.data.input_tokens)} / ${formatCount(overview.data.output_tokens)}`}
          />
        </dl>
      )}

      <div role="tablist" aria-label="Filter runs" className="mb-4 flex gap-1 border-b">
        {FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={f === filter}
            onClick={() => navigate(`/p/${projectId}/traces${f.query ? `?${f.query}` : ""}`)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 font-medium text-sm",
              f === filter
                ? "border-ink text-ink"
                : "border-transparent text-graphite hover:text-ink",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {first.state === "loading" && <Loading label="Loading runs" />}
      {first.state === "error" && <ErrorNote error={first.error} onRetry={first.reload} />}
      {first.state === "ready" && rows.length === 0 && (
        <Empty title={filter.query ? "No runs match this filter" : "No runs recorded yet"}>
          {filter.query ? (
            "Try another filter."
          ) : (
            <>
              Create an API key under{" "}
              <Link
                to={`/p/${projectId}/keys`}
                className="text-cobalt underline-offset-4 hover:underline"
              >
                API keys
              </Link>
              , then instrument your agent with the Python SDK. Runs appear here as soon as they
              finish.
            </>
          )}
        </Empty>
      )}
      {rows.length > 0 && (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b text-graphite">
              <tr>
                <th className="px-4 py-2.5 font-medium">Run</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium">Started</th>
                <th className="px-4 py-2.5 text-right font-medium">Duration</th>
                <th className="px-4 py-2.5 text-right font-medium">Steps</th>
                <th className="px-4 py-2.5 font-medium">Security</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((trace) => (
                <TraceRow key={trace.trace_id} trace={trace} projectId={projectId} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor && (
        <Button className="mt-4" onClick={() => void loadMore()} disabled={loadingMore}>
          {loadingMore ? "Loading…" : "Show older runs"}
        </Button>
      )}
    </>
  );
}

function TraceRow({ trace, projectId }: { trace: TraceSummary; projectId: string }) {
  const href = `/p/${projectId}/traces/${trace.trace_id}`;
  return (
    <tr className="group cursor-pointer hover:bg-paper" onClick={() => navigate(href)}>
      <td className="px-4 py-3">
        <Link to={href} className="font-medium text-[15px] group-hover:text-cobalt">
          {trace.agent_name ?? "Unnamed run"}
        </Link>
        <div className="mt-0.5 flex items-center gap-2">
          <span className="font-mono text-[12px] text-graphite">{shortId(trace.trace_id, 12)}</span>
          {trace.llm_mode === "scripted" && <ScriptedLabel />}
        </div>
      </td>
      <td className="px-4 py-3">
        <Status status={trace.status} />
      </td>
      <td className="px-4 py-3 text-graphite" title={formatTime(trace.started_at)}>
        {formatRelative(trace.started_at)}
      </td>
      <td className="px-4 py-3 text-right font-mono text-[13px]">
        {formatDuration(trace.duration_ms)}
      </td>
      <td className="px-4 py-3 text-right font-mono text-[13px]">{trace.span_count}</td>
      <td className="px-4 py-3">
        {trace.blocked_count > 0 ? (
          <span className="inline-flex items-center gap-2 font-medium">
            <span aria-hidden className="tape inline-block h-3 w-5 rounded-[2px]" />
            {trace.blocked_count} blocked
          </span>
        ) : trace.incident_count > 0 ? (
          <span className="font-medium">{trace.incident_count} flagged</span>
        ) : (
          <span className="text-graphite">None</span>
        )}
      </td>
    </tr>
  );
}

function Stat({ label, value, tape = false }: { label: string; value: string; tape?: boolean }) {
  return (
    <div className="min-w-28">
      <dt className="text-graphite text-sm">{label}</dt>
      <dd className="mt-0.5 flex items-center gap-2 font-bold text-[22px]">
        {tape && <span aria-hidden className="tape inline-block h-3.5 w-6 rounded-[2px]" />}
        {value}
      </dd>
    </div>
  );
}
