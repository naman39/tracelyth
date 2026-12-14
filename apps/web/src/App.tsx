import { type HealthResponse, healthResponseSchema } from "@tracelyth/shared";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

type HealthState =
  { kind: "loading" } | { kind: "ok"; health: HealthResponse } | { kind: "unreachable" };

/** Placeholder shell for Phase 1. Shows real server health; the dashboard arrives in Phase 5. */
export function App() {
  const [state, setState] = useState<HealthState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/healthz", { signal: controller.signal })
      .then((res) => res.json())
      .then((json: unknown) => {
        const parsed = healthResponseSchema.safeParse(json);
        setState(parsed.success ? { kind: "ok", health: parsed.data } : { kind: "unreachable" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: "unreachable" });
      });
    return () => controller.abort();
  }, []);

  const healthy = state.kind === "ok" && state.health.status === "ok";

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="font-semibold text-3xl tracking-tight">Tracelyth</h1>
        <p className="mt-1 text-muted-foreground">Every action leaves a trace.</p>
      </div>
      <section className="rounded-lg border bg-card p-4">
        <h2 className="text-muted-foreground text-sm">Server status</h2>
        <p className="mt-2 flex items-center gap-2 font-mono text-sm">
          <span
            aria-hidden
            className={cn(
              "size-2 rounded-full",
              state.kind === "loading" && "bg-muted-foreground",
              state.kind !== "loading" && (healthy ? "bg-success" : "bg-danger"),
            )}
          />
          {state.kind === "loading" && "checking…"}
          {state.kind === "unreachable" && "API unreachable"}
          {state.kind === "ok" &&
            `api ${state.health.status} · database ${state.health.database} · v${state.health.version}`}
        </p>
      </section>
      <p className="text-muted-foreground text-sm">
        Phase 1 skeleton. The dashboard is built in Phase 5.
      </p>
    </main>
  );
}
