/**
 * The AI write-up for an incident. Kept visibly apart from the fact sheet: dashed outline,
 * "AI-generated" in its heading, and every claim links to the steps it cites so a reader can
 * check it. Text is rendered as plain text only.
 */
import { type Analysis, analysisResponseSchema, type Span } from "@tracelyth/shared";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { ApiError, api } from "@/lib/api";
import { formatCount, formatRelative } from "@/lib/format";
import { Link } from "@/lib/router";

const POLL_MS = 2500;

interface Props {
  projectId: string;
  incidentId: string;
  traceHref: string;
  analysis: Analysis | null;
  available: boolean;
  /** Names for cited steps; the spans the page already has. */
  spans: Span[];
  /** Re-fetches the incident, which carries the latest write-up. */
  reload: () => void;
}

export function WriteUp({
  projectId,
  incidentId,
  traceHref,
  analysis,
  available,
  spans,
  reload,
}: Props) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = analysis?.status === "pending";

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(reload, POLL_MS);
    return () => clearTimeout(timer);
  }, [pending, reload]);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      await api.post(
        `/api/projects/${projectId}/incidents/${incidentId}/analyses`,
        analysisResponseSchema,
        {},
      );
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) {
        setError(e instanceof ApiError ? e.message : "Couldn't start the write-up.");
      }
    } finally {
      setStarting(false);
      reload();
    }
  }

  const stepLink = (id: string) => {
    const span = spans.find((s) => s.span_id === id);
    return (
      <Link
        key={id}
        to={`${traceHref}?span=${id}`}
        className="font-mono text-[13px] text-cobalt underline-offset-4 hover:underline"
      >
        {span ? (span.tool_name ?? span.name) : id}
      </Link>
    );
  };

  return (
    <section
      aria-labelledby="writeup"
      className="mt-8 rounded-md border border-graphite/60 border-dashed bg-surface/60 p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="writeup" className="font-bold text-xl">
          AI-generated write-up
        </h2>
        {available && analysis && !pending && (
          <Button variant="quiet" onClick={start} disabled={starting}>
            Write a new one
          </Button>
        )}
      </div>
      <p className="mt-1 max-w-prose text-graphite text-sm">
        A model's reading of this incident. It can be wrong: check each claim against the steps it
        cites. It can't change the incident, and nothing in it is run.
      </p>

      <div aria-live="polite" className="mt-5">
        {!available && !analysis && (
          <p className="text-graphite">
            AI write-ups aren't set up on this server. They need an Anthropic API key in the
            server's configuration.
          </p>
        )}

        {available && !analysis && (
          <div>
            <Button variant="primary" onClick={start} disabled={starting}>
              Draft a write-up
            </Button>
            <p className="mt-3 max-w-prose text-graphite text-sm">
              Sends the fact sheet and up to 30 recorded steps, with secrets redacted, to
              Anthropic's API. Recorded content is marked as untrusted data, and the model is given
              no tools.
            </p>
          </div>
        )}

        {pending && (
          <p className="text-graphite">Writing the write-up. This usually takes under a minute…</p>
        )}

        {(analysis?.status === "failed" || analysis?.status === "rejected") && (
          <div>
            <p className="font-medium">
              {analysis.status === "rejected"
                ? "The write-up was discarded because it didn't pass the checks."
                : "The write-up didn't finish."}
            </p>
            {analysis.failure_reason && (
              <p className="mt-1 text-graphite">{analysis.failure_reason}</p>
            )}
            <p className="mt-1 text-graphite text-sm">The fact sheet above is unaffected.</p>
            {available && (
              <Button className="mt-3" onClick={start} disabled={starting}>
                Try again
              </Button>
            )}
          </div>
        )}

        {analysis?.status === "completed" && analysis.result && (
          <div className="space-y-6">
            <p className="max-w-prose text-[17px] leading-relaxed">{analysis.result.summary}</p>

            {analysis.result.timeline.length > 0 && (
              <div>
                <h3 className="font-bold">What happened</h3>
                <ol className="mt-2 space-y-2 border-rule border-l pl-4">
                  {analysis.result.timeline.map((item, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written.
                    <li key={i}>
                      <p>{item.observation}</p>
                      <p className="mt-0.5 text-sm">{stepLink(item.span_id)}</p>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div>
              <h3 className="font-bold">Likely cause</h3>
              <p className="mt-2 max-w-prose">{analysis.result.likely_cause.text}</p>
              <p className="mt-1 flex flex-wrap gap-x-3 text-sm">
                <span className="text-graphite">Cites</span>
                {analysis.result.likely_cause.evidence.map(stepLink)}
              </p>
            </div>

            {analysis.result.remediation.length > 0 && (
              <div>
                <h3 className="font-bold">Suggestions</h3>
                <p className="text-graphite text-sm">
                  For a person to weigh up. None of these is applied.
                </p>
                <ul className="mt-2 space-y-3">
                  {analysis.result.remediation.map((item, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written.
                    <li key={i}>
                      <p className="font-medium">{item.action}</p>
                      <p className="text-graphite">{item.rationale}</p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {analysis.result.caveats.length > 0 && (
              <div>
                <h3 className="font-bold">Caveats</h3>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-graphite">
                  {analysis.result.caveats.map((c, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed once written.
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="border-rule border-t pt-3 text-graphite text-sm">
              Written by{" "}
              <span className="font-mono text-[13px]">{analysis.model ?? "unknown model"}</span>
              {analysis.completed_at && <> {formatRelative(analysis.completed_at)}</>}
              {analysis.input_tokens !== null && analysis.output_tokens !== null && (
                <>
                  , {formatCount(analysis.input_tokens)} tokens in and{" "}
                  {formatCount(analysis.output_tokens)} out
                </>
              )}
              .
            </p>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 font-medium text-alarm">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
