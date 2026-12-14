/**
 * Dev-only fixture mode: `TRACELYTH_FIXTURES=1 bun run dev`.
 *
 * `TRACELYTH_FIXTURES=signed-out` answers every request with 401, to show the sign-in pages.
 *
 * Serves the dashboard API from JSON captured by scripts/e2e/demo-golden.sh in CI, which
 * recorded real API responses for the synthetic demo runs. Read-only: writes return an
 * error. Never part of a production build.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Plugin } from "vite";

const dir = new URL(".", import.meta.url).pathname;
const load = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), "utf8"));

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function error(res: ServerResponse, status: number, code: string, message: string) {
  send(res, status, { error: { code, message, request_id: "fixture" } });
}

/**
 * The recorded incident, with the AI write-up fields. `TRACELYTH_FIXTURES=writeup` adds
 * fixtures/analysis.sample.json: hand-written sample text for checking the layout, marked as
 * such in its own words and model name. It is not model output and must never be shown as such.
 */
function incidentDetail(): unknown {
  const detail = load("incident.json") as Record<string, unknown>;
  const sample = process.env.TRACELYTH_FIXTURES === "writeup";
  return {
    analysis: sample ? load("analysis.sample.json") : null,
    analysis_available: sample,
    ...detail,
    ...(sample ? { analysis: load("analysis.sample.json"), analysis_available: true } : {}),
  };
}

function route(path: string): unknown {
  if (path === "/api/auth/me") {
    return { user: { id: "00000000-0000-4000-8000-000000000000", email: "demo@example.test" } };
  }
  if (path === "/api/projects") return load("projects.json");
  const m = path.match(/^\/api\/projects\/[^/]+(\/.*)?$/);
  if (!m) return undefined;
  const rest = m[1] ?? "";
  if (rest === "") return (load("projects.json") as { data: unknown[] }).data[0];
  if (rest === "/overview") return load("overview.json");
  if (rest === "/traces") return load("traces.json");
  if (rest === "/incidents") return load("incidents.json");
  if (rest === "/policies") return load("policies.json");
  if (rest === "/api-keys") return load("api-keys.json");
  if (rest.startsWith("/incidents/")) return incidentDetail();
  const trace = rest.match(/^\/traces\/([0-9a-f]{32})$/);
  if (trace) {
    for (const name of ["trace-normal.json", "trace-injection.json"]) {
      const detail = load(name) as { trace: { trace_id: string } };
      if (detail.trace.trace_id === trace[1]) return detail;
    }
  }
  return undefined;
}

export function fixtures(): Plugin {
  return {
    name: "tracelyth-fixtures",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const path = (req.url ?? "").split("?")[0] ?? "";
        if (!path.startsWith("/api/")) return next();
        if (req.method !== "GET") {
          return error(res, 400, "validation_failed", "Fixture mode is read-only.");
        }
        if (process.env.TRACELYTH_FIXTURES === "signed-out") {
          return error(res, 401, "unauthorized", "Not signed in");
        }
        const body = route(path);
        if (body === undefined) return error(res, 404, "not_found", "No fixture for this path");
        send(res, 200, body);
      });
    },
  };
}
