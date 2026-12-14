import {
  type FactKind,
  type Incident,
  incidentDetailSchema,
  incidentSchema,
  pageSchema,
} from "@tracelyth/shared";
import { Empty, ErrorNote, Loading, PageHeader, ScriptedLabel, Severity } from "@/components/ui";
import { WriteUp } from "@/components/WriteUp";
import { api } from "@/lib/api";
import { formatRelative, formatTime, RULE_LABELS } from "@/lib/format";
import { Link, navigate, useLocation } from "@/lib/router";
import { useResource } from "@/lib/use-resource";
import { cn } from "@/lib/utils";
import { Inspector } from "./TraceDetail";

const incidentPage = pageSchema(incidentSchema);

const OUTCOME_FILTERS = [
  { label: "All incidents", query: "" },
  { label: "Blocked", query: "outcome=blocked" },
  { label: "Flagged only", query: "outcome=allowed_monitor" },
] as const;

export function IncidentsPage({ projectId }: { projectId: string }) {
  const { search } = useLocation();
  const filter =
    OUTCOME_FILTERS.find((f) => f.query && search.toString() === f.query) ?? OUTCOME_FILTERS[0];
  const incidents = useResource(`incidents:${projectId}:${filter.query}`, (signal) =>
    api.get(`/api/projects/${projectId}/incidents?${filter.query}`, incidentPage, signal),
  );

  return (
    <>
      <PageHeader title="Incidents" />
      <p className="-mt-3 mb-6 max-w-prose text-graphite">
        A tool call that matched a policy. Blocked calls never ran; flagged calls ran because their
        policy is in monitor mode.
      </p>
      <div role="tablist" aria-label="Filter incidents" className="mb-4 flex gap-1 border-b">
        {OUTCOME_FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={f === filter}
            onClick={() => navigate(`/p/${projectId}/incidents${f.query ? `?${f.query}` : ""}`)}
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
      {incidents.state === "loading" && <Loading label="Loading incidents" />}
      {incidents.state === "error" && (
        <ErrorNote error={incidents.error} onRetry={incidents.reload} />
      )}
      {incidents.state === "ready" && incidents.data.data.length === 0 && (
        <Empty title="No incidents">
          Incidents appear when a guarded tool call matches a policy. Mark sensitive tools with{" "}
          <code className="font-mono text-[13px]">@tl.tool(restricted=True)</code> and add policies
          under{" "}
          <Link
            to={`/p/${projectId}/policies`}
            className="text-cobalt underline-offset-4 hover:underline"
          >
            Policies
          </Link>
          .
        </Empty>
      )}
      {incidents.state === "ready" && incidents.data.data.length > 0 && (
        <ul className="divide-y rounded-md border bg-surface">
          {incidents.data.data.map((incident) => (
            <IncidentRow key={incident.id} incident={incident} projectId={projectId} />
          ))}
        </ul>
      )}
    </>
  );
}

function IncidentRow({ incident, projectId }: { incident: Incident; projectId: string }) {
  const blocked = incident.outcome === "blocked";
  return (
    <li>
      <Link
        to={`/p/${projectId}/incidents/${incident.id}`}
        className="group grid grid-cols-[8px_1fr] gap-4 hover:bg-paper"
      >
        <span aria-hidden className={cn(blocked ? "tape" : "bg-tape/40")} />
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3.5 pr-4">
          <Severity severity={incident.severity} />
          <span className="min-w-0 flex-1 font-medium group-hover:text-cobalt">
            {incident.description}
          </span>
          <span className="text-graphite text-sm" title={formatTime(incident.occurred_at)}>
            {formatRelative(incident.occurred_at)}
          </span>
        </span>
      </Link>
    </li>
  );
}

const FACT_KINDS: Record<FactKind, { label: string; note: string; mark: string }> = {
  observed: {
    label: "Observed",
    note: "Recorded by the SDK",
    mark: "bg-ink",
  },
  violation: {
    label: "Policy violation",
    note: "Matched a policy",
    mark: "tape",
  },
  blocked: {
    label: "Blocked (reported by SDK)",
    note: "What the SDK says it did",
    mark: "bg-teal",
  },
  inferred: {
    label: "Inferred, not confirmed",
    note: "A possible explanation",
    mark: "border border-dashed border-graphite bg-surface",
  },
};

export function IncidentDetailPage({
  projectId,
  incidentId,
}: {
  projectId: string;
  incidentId: string;
}) {
  const detail = useResource(`incident:${projectId}:${incidentId}`, (signal) =>
    api.get(`/api/projects/${projectId}/incidents/${incidentId}`, incidentDetailSchema, signal),
  );

  return (
    <>
      <Link to={`/p/${projectId}/incidents`} className="text-graphite text-sm hover:text-ink">
        ← All incidents
      </Link>
      {detail.state === "loading" && <Loading label="Loading incident" />}
      {detail.state === "error" && (
        <div className="mt-6">
          <ErrorNote error={detail.error} />
        </div>
      )}
      {detail.state === "ready" && (
        <IncidentView projectId={projectId} detail={detail.data} reload={detail.reload} />
      )}
    </>
  );
}

type Detail = ReturnType<typeof incidentDetailSchema.parse>;

function IncidentView({
  projectId,
  detail,
  reload,
}: {
  projectId: string;
  detail: Detail;
  reload: () => void;
}) {
  const { incident, trace, facts, spans } = detail;
  const blocked = incident.outcome === "blocked";
  const traceHref = `/p/${projectId}/traces/${trace.trace_id}`;
  const subject = spans.find((s) => s.span_id === incident.span_id);
  const policy = incident.policy;

  return (
    <div className="mt-4">
      <header className="overflow-hidden rounded-md border border-ink bg-surface">
        <div aria-hidden className={cn("h-3", blocked ? "tape" : "bg-tape/50")} />
        <div className="p-6">
          <div className="flex flex-wrap items-center gap-3">
            <Severity severity={incident.severity} />
            <span className="font-medium text-sm">
              {blocked ? "Blocked before it ran" : "Allowed and flagged"}
            </span>
            {trace.llm_mode === "scripted" && <ScriptedLabel />}
          </div>
          <h1 className="mt-3 max-w-3xl font-bold text-[26px] leading-tight">
            {incident.description}
          </h1>
          <dl className="mt-5 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <Meta label="Tool" value={incident.tool_name} mono />
            <Meta
              label="Resource"
              value={incident.resource ?? "None declared"}
              mono={!!incident.resource}
            />
            <Meta
              label="Reason"
              value={policy.rule ? (RULE_LABELS[policy.rule] ?? policy.rule) : "Not recorded"}
            />
            <Meta label="When" value={formatTime(incident.occurred_at)} />
          </dl>
          <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <Link
              to={`${traceHref}?span=${incident.span_id}`}
              className="font-medium text-cobalt underline-offset-4 hover:underline"
            >
              Open the run at this step
            </Link>
            <Link
              to={`${traceHref}?span=${spans[0]?.span_id ?? incident.span_id}&step=1`}
              className="font-medium text-cobalt underline-offset-4 hover:underline"
            >
              Replay the run
            </Link>
          </div>
        </div>
      </header>

      <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <section aria-labelledby="facts">
          <h2 id="facts" className="font-bold text-xl">
            Fact sheet
          </h2>
          <p className="mt-1 max-w-prose text-graphite text-sm">
            Built from stored records only, with no AI involved. Each statement says what kind of
            claim it is.
          </p>
          <ol className="mt-5 space-y-3">
            {facts.map((fact, i) => {
              const kind = FACT_KINDS[fact.kind];
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: facts have no id and never reorder.
                <li key={i} className="rounded-md border bg-surface p-4">
                  <p className="flex items-center gap-2 font-medium text-sm">
                    <span
                      aria-hidden
                      className={cn("inline-block h-3 w-5 rounded-[2px]", kind.mark)}
                    />
                    {kind.label}
                    <span className="ml-1 font-normal text-graphite">{kind.note}</span>
                  </p>
                  <p className="mt-2">{fact.statement}</p>
                  {fact.span_ids.length > 0 && (
                    <p className="mt-2 flex flex-wrap gap-x-3 text-sm">
                      {fact.span_ids.map((id) => {
                        const span = spans.find((s) => s.span_id === id);
                        return (
                          <Link
                            key={id}
                            to={`${traceHref}?span=${id}`}
                            className="text-cobalt underline-offset-4 hover:underline"
                          >
                            {span ? (span.tool_name ?? span.name) : id}
                          </Link>
                        );
                      })}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          <dl className="mt-6 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
            <Meta
              label="Policy"
              value={`${policy.name}${policy.version ? ` (v${policy.version})` : ""}`}
            />
            <Meta label="Mode" value={policy.mode ?? "Not recorded"} />
            <Meta label="Policy type" value={policy.type ?? "Not recorded"} mono />
            <Meta label="Incident" value={incident.id} mono />
          </dl>
          <WriteUp
            projectId={projectId}
            incidentId={incident.id}
            traceHref={traceHref}
            analysis={detail.analysis}
            available={detail.analysis_available}
            spans={spans}
            reload={reload}
          />
        </section>
        {subject ? (
          <Inspector span={subject} />
        ) : (
          <p className="text-graphite">The step this incident names has not been received.</p>
        )}
      </div>
    </div>
  );
}

function Meta({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-graphite">{label}</dt>
      <dd className={cn("mt-0.5 break-words", mono && "font-mono text-[13px]")}>{value}</dd>
    </div>
  );
}
