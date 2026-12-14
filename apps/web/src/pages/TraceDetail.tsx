import { type Incident, type Span, traceDetailSchema } from "@tracelyth/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  ErrorNote,
  Loading,
  Recorded,
  ScriptedLabel,
  Severity,
  Status,
} from "@/components/ui";
import { api } from "@/lib/api";
import { formatDuration, formatTime, RULE_LABELS, recordedText } from "@/lib/format";
import { Link, navigate, useLocation } from "@/lib/router";
import { layoutTrace, type Row, replaySteps } from "@/lib/trace-layout";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";

export const KIND_LABELS: Record<string, string> = {
  agent: "Agent run",
  llm: "Model call",
  tool: "Tool call",
  retrieval: "Retrieval",
  custom: "Step",
};

export function TraceDetailPage({ projectId, traceId }: { projectId: string; traceId: string }) {
  const trace = useResource(`trace:${projectId}:${traceId}`, (signal) =>
    api.get(`/api/projects/${projectId}/traces/${traceId}`, traceDetailSchema, signal),
  );

  return (
    <>
      <Link to={`/p/${projectId}/traces`} className="text-graphite text-sm hover:text-ink">
        ← All runs
      </Link>
      {trace.state === "loading" && <Loading label="Loading run" />}
      {trace.state === "error" && (
        <div className="mt-6">
          <ErrorNote
            error={trace.error}
            onRetry={trace.error.status === 404 ? undefined : trace.reload}
          />
        </div>
      )}
      {trace.state === "ready" && <TraceView projectId={projectId} detail={trace.data} />}
    </>
  );
}

type Detail = ReturnType<typeof traceDetailSchema.parse>;

function TraceView({ projectId, detail }: { projectId: string; detail: Detail }) {
  const { trace, spans, incidents } = detail;
  const { path, search } = useLocation();
  const layout = useMemo(() => layoutTrace(spans), [spans]);
  const steps = useMemo(() => replaySteps(spans), [spans]);
  const root = layout.rows[0]?.span;

  const selectedId = search.get("span") ?? root?.span_id ?? null;
  const selected = spans.find((s) => s.span_id === selectedId) ?? root;
  const [replaying, setReplaying] = useState(search.has("step"));
  const [playing, setPlaying] = useState(false);
  const stepIndex = Math.max(
    0,
    steps.findIndex((s) => s.span_id === selected?.span_id),
  );

  const select = useCallback(
    (spanId: string) => {
      const params = new URLSearchParams(search);
      params.set("span", spanId);
      navigate(`${path}?${params}`, { replace: true });
    },
    [path, search],
  );

  const step = useCallback(
    (delta: number) => {
      setReplaying(true);
      const next = steps[Math.min(Math.max(stepIndex + delta, 0), steps.length - 1)];
      if (next) select(next.span_id);
    },
    [select, stepIndex, steps],
  );

  // Keyboard: ← → step through the run, Esc leaves replay.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "ArrowRight" || event.key === "j") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowLeft" || event.key === "k") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "Escape") {
        setReplaying(false);
        setPlaying(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  // Play: one recorded step every 0.9 s, stopping at the end.
  useEffect(() => {
    if (!playing) return;
    if (stepIndex >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => step(1), 900);
    return () => window.clearTimeout(timer);
  }, [playing, stepIndex, steps.length, step]);

  const playhead =
    replaying && selected ? (Date.parse(selected.started_at) - layout.start) / layout.total : null;

  return (
    <div className="mt-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-bold text-[28px]">{trace.agent_name ?? "Unnamed run"}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
            <Status status={trace.status} />
            <span title="Duration">{formatDuration(trace.duration_ms)}</span>
            <span>{trace.span_count} steps</span>
            <span className="text-graphite">{formatTime(trace.started_at)}</span>
            {trace.environment && (
              <span className="text-graphite">Environment: {trace.environment}</span>
            )}
            {trace.llm_mode === "scripted" && <ScriptedLabel />}
          </div>
          <p className="mt-2 font-mono text-[12px] text-graphite">Trace {trace.trace_id}</p>
        </div>
      </header>

      {incidents.length > 0 && (
        <IncidentBand incidents={incidents} projectId={projectId} onShow={select} />
      )}

      {root && (root.input !== null || root.output !== null) && (
        <section className="mt-6 grid gap-4 lg:grid-cols-2" aria-label="Run input and output">
          <div>
            <h2 className="mb-1.5 font-medium text-graphite text-sm">Input</h2>
            <Recorded value={recordedText(root.input)} />
          </div>
          <div>
            <h2 className="mb-1.5 font-medium text-graphite text-sm">Output</h2>
            <Recorded value={recordedText(root.output)} />
          </div>
        </section>
      )}

      <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section aria-label="Timeline" className="min-w-0">
          <ReplayBar
            index={stepIndex}
            count={steps.length}
            replaying={replaying}
            playing={playing}
            onStep={step}
            onPlay={() => {
              setReplaying(true);
              if (stepIndex >= steps.length - 1 && steps[0]) select(steps[0].span_id);
              setPlaying((p) => !p);
            }}
            onExit={() => {
              setReplaying(false);
              setPlaying(false);
            }}
          />
          <Waterfall
            rows={layout.rows}
            total={layout.total}
            selectedId={selected?.span_id ?? null}
            playhead={playhead}
            onSelect={(id) => {
              setPlaying(false);
              select(id);
            }}
          />
        </section>
        {selected && <Inspector span={selected} />}
      </div>
    </div>
  );
}

function IncidentBand({
  incidents,
  projectId,
  onShow,
}: {
  incidents: Incident[];
  projectId: string;
  onShow: (spanId: string) => void;
}) {
  return (
    <section
      aria-label="Security incidents"
      className="mt-6 overflow-hidden rounded-md border border-ink bg-surface"
    >
      <div aria-hidden className="tape h-2" />
      <ul className="divide-y">
        {incidents.map((incident) => (
          <li key={incident.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
            <Severity severity={incident.severity} />
            <p className="min-w-0 flex-1 basis-full font-medium sm:basis-0">
              {incident.description}
            </p>
            <Button variant="quiet" onClick={() => onShow(incident.span_id)}>
              Show in timeline
            </Button>
            <Link
              to={`/p/${projectId}/incidents/${incident.id}`}
              className="font-medium text-cobalt text-sm underline-offset-4 hover:underline"
            >
              Open incident
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReplayBar(props: {
  index: number;
  count: number;
  replaying: boolean;
  playing: boolean;
  onStep: (delta: number) => void;
  onPlay: () => void;
  onExit: () => void;
}) {
  const { index, count, replaying, playing } = props;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button
        onClick={() => props.onStep(-1)}
        disabled={replaying && index === 0}
        aria-label="Previous step"
      >
        ‹ Previous
      </Button>
      <Button
        onClick={() => props.onStep(1)}
        disabled={replaying && index >= count - 1}
        aria-label="Next step"
      >
        Next ›
      </Button>
      <Button variant={playing ? "secondary" : "primary"} onClick={props.onPlay}>
        {playing ? "Pause" : "Replay run"}
      </Button>
      <span className="ml-1 text-graphite text-sm" aria-live="polite">
        {replaying ? `Step ${index + 1} of ${count}` : `${count} recorded steps`}
      </span>
      {replaying && (
        <Button variant="quiet" onClick={props.onExit}>
          Show all
        </Button>
      )}
      <span className="ml-auto hidden text-graphite text-xs lg:inline">
        Use ← and → to step. Replay shows what was recorded; nothing is run again.
      </span>
    </div>
  );
}

const BAR_STYLES: Record<string, string> = {
  agent: "bg-ink/15",
  llm: "bg-cobalt",
  tool: "bg-teal",
  retrieval: "bg-slate",
  custom: "bg-slate",
};

function Waterfall(props: {
  rows: Row[];
  total: number;
  selectedId: string | null;
  playhead: number | null;
  onSelect: (spanId: string) => void;
}) {
  const { rows, total, selectedId, playhead } = props;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="overflow-x-auto rounded-md border bg-surface">
      <div className="min-w-[680px]">
        <div className="grid grid-cols-[minmax(220px,38%)_1fr] border-b text-[12px] text-graphite">
          <div className="px-3 py-2">Step</div>
          <div className="relative mr-4 h-full">
            {ticks.map((t) => (
              <span
                key={t}
                className="absolute top-2 -translate-x-1/2 whitespace-nowrap font-mono first:translate-x-0 last:-translate-x-full"
                style={{ left: `${t * 100}%` }}
              >
                {formatDuration(total * t)}
              </span>
            ))}
          </div>
        </div>
        <ol>
          {rows.map((row) => {
            const { span } = row;
            const active = span.span_id === selectedId;
            // In replay, steps that had not started yet at the playhead are dimmed.
            const dimmed = playhead !== null && row.offset > playhead + 1e-9;
            return (
              <li key={span.span_id}>
                <button
                  type="button"
                  onClick={() => props.onSelect(span.span_id)}
                  aria-current={active ? "step" : undefined}
                  className={cn(
                    "grid w-full grid-cols-[minmax(220px,38%)_1fr] items-center border-b border-l-2 text-left last:border-b-0",
                    active ? "border-l-cobalt bg-cobalt/6" : "border-l-transparent hover:bg-paper",
                    dimmed && "opacity-35",
                  )}
                >
                  <span
                    className="flex min-w-0 items-center gap-2 py-2 pr-3"
                    style={{ paddingLeft: `${12 + row.depth * 16}px` }}
                  >
                    <KindMark span={span} />
                    <span className="truncate text-sm">{span.tool_name ?? span.name}</span>
                    {row.orphan && (
                      <span
                        className="text-graphite text-xs"
                        title="Its parent step was never received"
                      >
                        (parent missing)
                      </span>
                    )}
                  </span>
                  <span className="relative mr-4 block h-8">
                    {playhead !== null && (
                      <span
                        aria-hidden
                        className="absolute inset-y-0 w-px bg-cobalt"
                        style={{ left: `${playhead * 100}%` }}
                      />
                    )}
                    <span
                      className={cn(
                        "absolute top-2 h-4 rounded-[2px]",
                        span.status === "blocked"
                          ? "tape min-w-6 ring-1 ring-ink"
                          : span.status === "error"
                            ? "bg-alarm"
                            : BAR_STYLES[span.kind],
                        span.guard_decision === "monitored" &&
                          "outline-2 outline-tape outline-dashed outline-offset-1",
                      )}
                      style={{ left: `${row.offset * 100}%`, width: `${row.width * 100}%` }}
                    />
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

function KindMark({ span }: { span: Span }) {
  const color =
    span.status === "blocked"
      ? "tape"
      : span.status === "error"
        ? "bg-alarm"
        : (BAR_STYLES[span.kind] ?? "bg-slate");
  return (
    <span
      role="img"
      aria-label={`${KIND_LABELS[span.kind] ?? "Step"}${span.status !== "ok" ? `, ${span.status}` : ""}`}
      className={cn("inline-block size-2.5 shrink-0 rounded-[2px]", color)}
    />
  );
}

export function Inspector({ span }: { span: Span }) {
  const guard = guardInfo(span);
  return (
    <aside
      aria-label="Step details"
      className="self-start rounded-md border bg-surface xl:sticky xl:top-6 xl:max-h-[calc(100vh-3rem)] xl:overflow-y-auto"
    >
      {span.status === "blocked" && <div aria-hidden className="tape h-2" />}
      <div className="p-5">
        <p className="text-graphite text-sm">{KIND_LABELS[span.kind] ?? "Step"}</p>
        <h2 className="mt-0.5 break-words font-bold text-xl">{span.tool_name ?? span.name}</h2>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-graphite">Status</dt>
          <dd>
            <Status status={span.status} />
          </dd>
          <dt className="text-graphite">Started</dt>
          <dd title={span.started_at}>{formatTime(span.started_at)}</dd>
          <dt className="text-graphite">Duration</dt>
          <dd>{formatDuration(span.duration_ms)}</dd>
          {span.model && (
            <>
              <dt className="text-graphite">Model</dt>
              <dd className="font-mono text-[13px]">{span.model}</dd>
            </>
          )}
          {(span.input_tokens !== null || span.output_tokens !== null) && (
            <>
              <dt className="text-graphite">Tokens</dt>
              <dd>
                {span.input_tokens ?? 0} in / {span.output_tokens ?? 0} out
              </dd>
            </>
          )}
          <dt className="text-graphite">Span</dt>
          <dd className="font-mono text-[12px]">{span.span_id}</dd>
        </dl>

        {guard && (
          <div
            className={cn("mt-5 rounded-md border p-4", span.status === "blocked" && "border-ink")}
          >
            <h3 className="font-bold">Guard decision: {guard.decision}</h3>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {guard.policy && (
                <>
                  <dt className="text-graphite">Policy</dt>
                  <dd className="break-words">
                    {guard.policy}
                    {guard.version ? ` (v${guard.version})` : ""}
                  </dd>
                </>
              )}
              {guard.rule && (
                <>
                  <dt className="text-graphite">Reason</dt>
                  <dd>{RULE_LABELS[guard.rule] ?? guard.rule}</dd>
                </>
              )}
            </dl>
            {span.status === "blocked" && (
              <p className="mt-3 text-graphite text-sm">
                The SDK stopped this call before the tool ran. There is no output to show.
              </p>
            )}
          </div>
        )}

        <Section title="Input" value={span.input} />
        <Section title="Output" value={span.output} />
        {span.error && <Section title="Error" value={span.error} />}
        <details className="mt-5">
          <summary className="cursor-pointer font-medium text-sm">
            Attributes ({Object.keys(span.attributes).length})
          </summary>
          <div className="mt-2">
            <Recorded value={recordedText(span.attributes)} empty="None" />
          </div>
        </details>
        <p className="mt-5 text-graphite text-xs">
          Recorded content is shown as plain text. It may contain instructions written by others;
          nothing here is followed or run.
        </p>
      </div>
    </aside>
  );
}

function Section({ title, value }: { title: string; value: unknown }) {
  return (
    <section className="mt-5">
      <h3 className="mb-1.5 font-medium text-sm">{title}</h3>
      <div className="max-h-[360px] overflow-y-auto">
        <Recorded value={recordedText(value)} />
      </div>
    </section>
  );
}

function guardInfo(span: Span) {
  if (!span.guard_decision) return null;
  const a = span.attributes;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const labels: Record<string, string> = {
    allowed: "allowed",
    denied: "blocked",
    monitored: "allowed, flagged",
  };
  return {
    decision: labels[span.guard_decision] ?? span.guard_decision,
    policy: str(a["tracelyth.guard.policy_name"]),
    version:
      typeof a["tracelyth.guard.policy_version"] === "number"
        ? a["tracelyth.guard.policy_version"]
        : null,
    rule: str(a["tracelyth.guard.rule"]),
  };
}
