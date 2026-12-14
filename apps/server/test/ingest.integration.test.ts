import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { createDatabase } from "../src/db/client";
import { connectTestDatabase, databaseUrl, makeApp, TestClient, truncateAll } from "./helpers";

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const ROOT = "a000000000000001";
const LLM = "a000000000000002";
const TOOL = "a000000000000003";
const sdk = { name: "tracelyth-python", version: "0.1.0" };

const at = (offsetMs: number) =>
  new Date(Date.UTC(2026, 11, 14, 12, 0, 0) + offsetMs).toISOString();

function span(spanId: string, parent: string | null, extra: Record<string, unknown> = {}) {
  return {
    trace_id: TRACE,
    span_id: spanId,
    parent_span_id: parent,
    name: "step",
    kind: "custom",
    status: "ok",
    start_time: at(0),
    end_time: at(100),
    ...extra,
  };
}

const rootSpan = span(ROOT, null, {
  name: "research_agent",
  kind: "agent",
  attributes: { "tracelyth.llm_mode": "scripted" },
  start_time: at(0),
  end_time: at(3000),
});
const llmSpan = span(LLM, ROOT, {
  name: "claude.messages.create",
  kind: "llm",
  model: "claude-test",
  usage: { input_tokens: 1200, output_tokens: 300 },
  start_time: at(100),
  end_time: at(1100),
});
const toolSpan = span(TOOL, ROOT, {
  name: "read_internal_document",
  kind: "tool",
  status: "blocked",
  tool_name: "read_internal_document",
  input: { doc_id: "internal:board-memo-q3" },
  guard: {
    decision: "denied",
    policy_id: null,
    policy_name: "restricted-tools",
    policy_version: 1,
    rule: "restricted_default_deny",
  },
  start_time: at(1200),
  end_time: at(1201),
});

function incident(extra: Record<string, unknown> = {}) {
  return {
    incident_id: "6f1c3a52-1f4e-4b8a-9d1e-0c2b3a4d5e6f",
    trace_id: TRACE,
    span_id: TOOL,
    policy_id: null,
    policy_snapshot: {
      name: "restricted-tools",
      type: "tool_access",
      version: 1,
      mode: "enforce",
      rule: "restricted_default_deny",
    },
    severity: "high",
    type: "restricted_tool",
    tool_name: "read_internal_document",
    resource: "internal:board-memo-q3",
    outcome: "blocked",
    occurred_at: at(1201),
    ...extra,
  };
}

describe.skipIf(!databaseUrl)("POST /v1/ingest", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: ReturnType<typeof makeApp>;
  let projectA: string;
  let projectB: string;
  let keyA: string;
  let keyB: string;

  const ingest = (key: string, body: unknown) =>
    app.request("/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });

  const traceRow = async (projectId: string) => {
    const [row] = await database.sql<Record<string, unknown>[]>`
      select * from traces where project_id = ${projectId} and trace_id = ${TRACE}`;
    return row;
  };

  beforeAll(async () => {
    database = await connectTestDatabase();
  });
  beforeEach(async () => {
    await truncateAll(database);
    app = makeApp({ db: database.db });
    const alice = new TestClient(app);
    await alice.signup("alice@example.com");
    projectA = (await alice.createProject("A")).id;
    projectB = (await alice.createProject("B")).id;
    keyA = (await alice.createKey(projectA)).key;
    keyB = (await alice.createKey(projectB)).key;
  });
  afterAll(async () => {
    await database.close();
  });

  test("stores a complete trace and computes its aggregates", async () => {
    const res = await ingest(keyA, {
      sdk,
      spans: [rootSpan, llmSpan, toolSpan],
      incidents: [incident()],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      accepted: { spans: 3, incidents: 1 },
      duplicates: { spans: 0, incidents: 0 },
    });

    const trace = await traceRow(projectA);
    expect(trace).toMatchObject({
      status: "ok",
      agent_name: "research_agent",
      root_span_id: ROOT,
      span_count: 3,
      blocked_count: 1,
      incident_count: 1,
      duration_ms: 3000,
    });
    expect(trace?.metadata).toEqual({ "tracelyth.llm_mode": "scripted" });
    expect(Number(trace?.input_tokens)).toBe(1200);
    expect(Number(trace?.output_tokens)).toBe(300);

    const [tool] = await database.sql<Record<string, unknown>[]>`
      select status, guard_decision, duration_ms, attributes from spans where span_id = ${TOOL}`;
    expect(tool).toMatchObject({ status: "blocked", guard_decision: "denied", duration_ms: 1 });
    expect(tool?.attributes).toMatchObject({ "tracelyth.guard.policy_name": "restricted-tools" });
  });

  test("re-sent batches are idempotent", async () => {
    const batch = { sdk, spans: [rootSpan, llmSpan], incidents: [incident()] };
    await ingest(keyA, batch);
    const again = await ingest(keyA, batch);
    expect(await again.json()).toEqual({
      accepted: { spans: 0, incidents: 0 },
      duplicates: { spans: 2, incidents: 1 },
    });
    const trace = await traceRow(projectA);
    expect(trace).toMatchObject({ span_count: 2, incident_count: 1 });
    expect(Number(trace?.input_tokens)).toBe(1200);
  });

  test("children and incidents may arrive before their parents", async () => {
    await ingest(keyA, { sdk, incidents: [incident()] });
    expect(await traceRow(projectA)).toMatchObject({
      status: "running",
      span_count: 0,
      incident_count: 1,
    });

    await ingest(keyA, { sdk, spans: [toolSpan, llmSpan] });
    expect(await traceRow(projectA)).toMatchObject({ status: "running", span_count: 2 });

    await ingest(keyA, { sdk, spans: [rootSpan] });
    const trace = await traceRow(projectA);
    expect(trace).toMatchObject({ status: "ok", span_count: 3, root_span_id: ROOT });
    expect(new Date(trace?.started_at as string).toISOString()).toBe(at(0));
  });

  test("a failed root marks the trace as error", async () => {
    await ingest(keyA, {
      sdk,
      spans: [{ ...rootSpan, status: "error", error: { type: "ValueError", message: "boom" } }],
    });
    expect(await traceRow(projectA)).toMatchObject({ status: "error" });
  });

  test("the project always comes from the key: identical trace IDs stay separate per project", async () => {
    await ingest(keyA, { sdk, spans: [rootSpan] });
    await ingest(keyB, { sdk, spans: [rootSpan, llmSpan] });
    expect(await traceRow(projectA)).toMatchObject({ span_count: 1 });
    expect(await traceRow(projectB)).toMatchObject({ span_count: 2 });
  });

  test("a policy ID from another project is not linked", async () => {
    const [foreign] = await database.sql<{ id: string }[]>`
      insert into security_policies (project_id, name, type, config)
      values (${projectB}, 'b-policy', 'tool_access', '{}'::jsonb) returning id`;
    const [own] = await database.sql<{ id: string }[]>`
      insert into security_policies (project_id, name, type, config)
      values (${projectA}, 'a-policy', 'tool_access', '{}'::jsonb) returning id`;

    await ingest(keyA, {
      sdk,
      incidents: [
        incident({ policy_id: foreign?.id }),
        incident({ incident_id: "7f1c3a52-1f4e-4b8a-9d1e-0c2b3a4d5e6f", policy_id: own?.id }),
      ],
    });
    const rows = await database.sql<{ client_incident_id: string; policy_id: string | null }[]>`
      select client_incident_id, policy_id from security_incidents order by client_incident_id`;
    expect(rows.map((r) => r.policy_id)).toEqual([null, own?.id ?? "missing"]);
  });

  test("NUL characters are stripped before storage", async () => {
    const res = await ingest(keyA, {
      sdk,
      spans: [{ ...rootSpan, name: "agent\u0000x", input: { "k\u0000": "a\u0000b" } }],
    });
    expect(res.status).toBe(200);
    const [row] = await database.sql<{ name: string; input: unknown }[]>`
      select name, input from spans`;
    expect(row).toEqual({ name: "agentx", input: { k: "ab" } });
  });

  test("invalid batches are rejected whole and store nothing", async () => {
    const cases = [
      { sdk, spans: [rootSpan, { ...llmSpan, project_id: projectB }] },
      { sdk, spans: [rootSpan, { ...llmSpan, kind: "shell" }] },
      { sdk, spans: [{ ...rootSpan, end_time: at(-1) }] },
      {
        sdk,
        spans: [
          { ...rootSpan, start_time: "2099-01-01T00:00:00Z", end_time: "2099-01-01T00:00:01Z" },
        ],
      },
    ];
    for (const body of cases) {
      const res = await ingest(keyA, body);
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: { code: string; details?: unknown[] } };
      expect(json.error.code).toBe("validation_failed");
    }
    const [{ n } = { n: -1 }] = await database.sql<{ n: number }[]>`
      select count(*)::int as n from spans`;
    expect(n).toBe(0);
  });

  test("validation errors never echo submitted values", async () => {
    const res = await ingest(keyA, {
      sdk,
      spans: [{ ...rootSpan, kind: "secret-value-123" }],
    });
    expect(await res.text()).not.toContain("secret-value-123");
  });

  test("records when a key was last used", async () => {
    await ingest(keyA, { sdk, spans: [rootSpan] });
    // Raw queries return timestamps as strings (Drizzle configures the driver that way).
    const [row] = await database.sql<{ last_used_at: string | null }[]>`
      select last_used_at from api_keys where project_id = ${projectA}`;
    const lastUsed = Date.parse(row?.last_used_at ?? "");
    expect(Number.isNaN(lastUsed)).toBe(false);
    expect(Math.abs(Date.now() - lastUsed)).toBeLessThan(60_000);
  });
});
