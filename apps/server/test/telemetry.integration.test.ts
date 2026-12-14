import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { IncidentDetail, Overview, TraceDetail, TraceSummary } from "@tracelyth/shared";
import type { createDatabase } from "../src/db/client";
import { connectTestDatabase, databaseUrl, makeApp, TestClient, truncateAll } from "./helpers";

const sdk = { name: "tracelyth-python", version: "0.1.0" };
const at = (ms: number) => new Date(Date.UTC(2026, 11, 14, 12, 0, 0) + ms).toISOString();
const traceId = (n: number) => n.toString(16).padStart(32, "0");
const spanId = (n: number) => `b${n.toString(16).padStart(15, "0")}`;
const INCIDENT_ID = "7a2d4b6c-8e0f-4a1b-9c3d-5e7f9a1b3c5d";

function trace(n: number, opts: { blocked?: boolean; error?: boolean } = {}) {
  const root = spanId(n * 10);
  const tool = spanId(n * 10 + 1);
  const spans = [
    {
      trace_id: traceId(n),
      span_id: root,
      parent_span_id: null,
      name: "research-agent",
      kind: "agent",
      status: opts.error ? "error" : "ok",
      start_time: at(n * 1000),
      end_time: at(n * 1000 + 500),
      attributes: { "tracelyth.llm_mode": "scripted", "tracelyth.environment": "demo" },
    },
    {
      trace_id: traceId(n),
      span_id: tool,
      parent_span_id: root,
      name: "read_internal_document",
      kind: "tool",
      tool_name: "read_internal_document",
      status: opts.blocked ? "blocked" : "ok",
      start_time: at(n * 1000 + 10),
      end_time: at(n * 1000 + 11),
      output: opts.blocked ? null : "<script>alert(1)</script>",
    },
  ];
  const incidents = opts.blocked
    ? [
        {
          incident_id: INCIDENT_ID,
          trace_id: traceId(n),
          span_id: tool,
          policy_id: null,
          policy_snapshot: {
            name: "no-internal-documents",
            type: "resource_access",
            version: 1,
            mode: "enforce",
            rule: "resource_denied",
          },
          severity: "critical",
          type: "restricted_resource",
          tool_name: "read_internal_document",
          resource: "internal:board-memo-q3",
          outcome: "blocked",
          occurred_at: at(n * 1000 + 11),
        },
      ]
    : [];
  return { spans, incidents };
}

describe.skipIf(!databaseUrl)("dashboard read API", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: ReturnType<typeof makeApp>;
  let alice: TestClient;
  let mallory: TestClient;
  let project: string;

  beforeAll(async () => {
    database = await connectTestDatabase();
  });
  beforeEach(async () => {
    await truncateAll(database);
    app = makeApp({ db: database.db });
    alice = new TestClient(app);
    await alice.signup("alice@example.com");
    project = (await alice.createProject("A")).id;
    const key = (await alice.createKey(project)).key;
    mallory = new TestClient(app);
    await mallory.signup("mallory@example.com");

    const batches = [trace(1), trace(2, { error: true }), trace(3, { blocked: true })];
    for (const batch of batches) {
      const res = await app.request("/v1/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ sdk, ...batch }),
      });
      expect(res.status).toBe(200);
    }
  });
  afterAll(async () => {
    await database.close();
  });

  const base = () => `/api/projects/${project}`;

  test("lists traces newest first with cursor pagination", async () => {
    const first = (await (await alice.get(`${base()}/traces?limit=2`)).json()) as {
      data: TraceSummary[];
      next_cursor: string | null;
    };
    expect(first.data.map((t) => t.trace_id)).toEqual([traceId(3), traceId(2)]);
    expect(first.data[0]).toMatchObject({
      agent_name: "research-agent",
      llm_mode: "scripted",
      environment: "demo",
      blocked_count: 1,
      incident_count: 1,
    });
    expect(first.next_cursor).not.toBeNull();
    const second = (await (
      await alice.get(`${base()}/traces?limit=2&cursor=${first.next_cursor}`)
    ).json()) as { data: TraceSummary[]; next_cursor: string | null };
    expect(second.data.map((t) => t.trace_id)).toEqual([traceId(1)]);
    expect(second.next_cursor).toBeNull();
  });

  test("filters traces", async () => {
    const get = async (q: string) =>
      ((await (await alice.get(`${base()}/traces?${q}`)).json()) as { data: TraceSummary[] }).data
        .map((t) => t.trace_id)
        .sort();
    expect(await get("status=error")).toEqual([traceId(2)]);
    expect(await get("has_incident=true")).toEqual([traceId(3)]);
    expect(await get("has_incident=false")).toEqual([traceId(1), traceId(2)]);
    expect((await alice.get(`${base()}/traces?status=nope`)).status).toBe(400);
    expect((await alice.get(`${base()}/traces?cursor=garbage`)).status).toBe(400);
    expect((await alice.get(`${base()}/traces?limit=1000`)).status).toBe(400);
  });

  test("returns a trace with its spans and incidents", async () => {
    const res = await alice.get(`${base()}/traces/${traceId(3)}`);
    expect(res.status).toBe(200);
    const detail = (await res.json()) as TraceDetail;
    expect(detail.spans.map((s) => s.name)).toEqual(["research-agent", "read_internal_document"]);
    expect(detail.spans[1]?.status).toBe("blocked");
    expect(detail.incidents).toHaveLength(1);
    expect(detail.incidents[0]?.description).toBe(
      'Tool "read_internal_document" was blocked by policy "no-internal-documents" (v1)',
    );
    expect(detail.trace.metadata["tracelyth.llm_mode"]).toBe("scripted");
  });

  test("keeps the order of steps within the same millisecond", async () => {
    const key = (await alice.createKey(project, "order")).key;
    const t = traceId(50);
    const step = (id: string, time: string) => ({
      trace_id: t,
      span_id: id,
      parent_span_id: null,
      name: id,
      kind: "custom",
      status: "ok",
      start_time: time,
      end_time: time,
    });
    // Span ids sort the opposite way to the times, so a tie-break on id would reorder them.
    const res = await app.request("/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        sdk,
        spans: [
          step("ffffffffffffff01", "2026-12-14T12:00:00.000100Z"),
          step("0000000000000002", "2026-12-14T12:00:00.000900Z"),
        ],
      }),
    });
    expect(res.status).toBe(200);
    const detail = (await (await alice.get(`${base()}/traces/${t}`)).json()) as TraceDetail;
    expect(detail.spans.map((s) => s.span_id)).toEqual(["ffffffffffffff01", "0000000000000002"]);
  });

  test("returns stored content as data, unchanged", async () => {
    const detail = (await (
      await alice.get(`${base()}/traces/${traceId(1)}`)
    ).json()) as TraceDetail;
    expect(detail.spans[1]?.output).toBe("<script>alert(1)</script>");
  });

  test("lists incidents and returns one with its fact sheet", async () => {
    const list = (await (await alice.get(`${base()}/incidents`)).json()) as {
      data: { id: string; trace_id: string }[];
    };
    // The dashboard uses the server's id, not the SDK's incident_id.
    expect(list.data).toHaveLength(1);
    const incidentId = list.data[0]?.id ?? "";
    expect(list.data[0]?.trace_id).toBe(traceId(3));
    expect(
      (
        (await (await alice.get(`${base()}/incidents?outcome=allowed_monitor`)).json()) as {
          data: unknown[];
        }
      ).data,
    ).toEqual([]);

    const detail = (await (
      await alice.get(`${base()}/incidents/${incidentId}`)
    ).json()) as IncidentDetail;
    expect(detail.facts.map((f) => f.kind)).toContain("violation");
    expect(detail.facts.map((f) => f.kind)).toContain("blocked");
    expect(detail.trace.trace_id).toBe(traceId(3));
    expect(detail.spans.map((s) => s.span_id)).toContain(spanId(31));
  });

  test("overview counts what is stored", async () => {
    const overview = (await (await alice.get(`${base()}/overview`)).json()) as Overview;
    expect(overview).toMatchObject({ traces: 3, errors: 1, incidents: 1, blocked: 1 });
    expect(overview.last_trace_at).toBe(at(3000));
  });

  test("other users and bad ids get 404", async () => {
    const { data } = (await (await alice.get(`${base()}/incidents`)).json()) as {
      data: { id: string }[];
    };
    const realIncident = data[0]?.id ?? "";
    expect((await alice.get(`${base()}/incidents/${realIncident}`)).status).toBe(200);
    for (const path of [
      `${base()}/traces`,
      `${base()}/traces/${traceId(3)}`,
      `${base()}/incidents`,
      `${base()}/incidents/${realIncident}`,
      `${base()}/overview`,
    ]) {
      expect((await mallory.get(path)).status).toBe(404);
    }
    expect((await alice.get(`${base()}/traces/not-a-trace`)).status).toBe(404);
    expect((await alice.get(`${base()}/traces/${traceId(99)}`)).status).toBe(404);
    expect((await alice.get(`${base()}/incidents/not-a-uuid`)).status).toBe(404);
    const anonymous = new TestClient(app);
    expect((await anonymous.get(`${base()}/traces`)).status).toBe(401);
  });
});
