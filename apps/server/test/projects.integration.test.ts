import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { createDatabase } from "../src/db/client";
import { connectTestDatabase, databaseUrl, makeApp, TestClient, truncateAll } from "./helpers";

const MISSING = "00000000-0000-4000-8000-000000000000";

describe.skipIf(!databaseUrl)("projects and API keys", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: ReturnType<typeof makeApp>;
  let alice: TestClient;
  let bob: TestClient;

  beforeAll(async () => {
    database = await connectTestDatabase();
  });
  beforeEach(async () => {
    await truncateAll(database);
    app = makeApp({ db: database.db });
    alice = new TestClient(app);
    bob = new TestClient(app);
    await alice.signup("alice@example.com");
    await bob.signup("bob@example.com");
  });
  afterAll(async () => {
    await database.close();
  });

  test("project routes require a session", async () => {
    const anonymous = new TestClient(app);
    expect((await anonymous.get("/api/projects")).status).toBe(401);
    expect((await anonymous.post("/api/projects", { name: "x" })).status).toBe(401);
  });

  test("create, list and fetch a project", async () => {
    const created = await alice.createProject("Research agent");
    const list = (await (await alice.get("/api/projects")).json()) as { data: { id: string }[] };
    expect(list.data.map((p) => p.id)).toEqual([created.id]);
    const one = await alice.get(`/api/projects/${created.id}`);
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({ id: created.id, name: "Research agent" });
  });

  test("invalid project input is rejected", async () => {
    expect((await alice.post("/api/projects", { name: "" })).status).toBe(400);
    expect((await alice.post("/api/projects", { name: "x".repeat(101) })).status).toBe(400);
    expect((await alice.post("/api/projects", { name: "ok", owner_id: MISSING })).status).toBe(400);
  });

  test("another user's project is indistinguishable from a missing one on every route", async () => {
    const project = await alice.createProject();
    const key = await alice.createKey(project.id);

    const attempts = [
      () => bob.get(`/api/projects/${project.id}`),
      () => bob.get(`/api/projects/${project.id}/api-keys`),
      () => bob.post(`/api/projects/${project.id}/api-keys`, { name: "stolen" }),
      () => bob.post(`/api/projects/${project.id}/api-keys/${key.id}/revoke`),
    ];
    for (const attempt of attempts) {
      const res = await attempt();
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
    }
    for (const missing of [MISSING, "not-a-uuid"]) {
      expect((await bob.get(`/api/projects/${missing}`)).status).toBe(404);
    }

    const bobs = (await (await bob.get("/api/projects")).json()) as { data: unknown[] };
    expect(bobs.data).toEqual([]);

    const [row] = await database.sql<{ revoked_at: Date | null }[]>`
      select revoked_at from api_keys where id = ${key.id}`;
    expect(row?.revoked_at).toBeNull();
  });

  test("a key ID from one project cannot be revoked through another project's path", async () => {
    const aliceProject = await alice.createProject();
    const aliceKey = await alice.createKey(aliceProject.id);
    const bobProject = await bob.createProject();
    const res = await bob.post(`/api/projects/${bobProject.id}/api-keys/${aliceKey.id}/revoke`);
    expect(res.status).toBe(404);
  });

  test("the full key is returned once and only its hash is stored", async () => {
    const project = await alice.createProject();
    const res = await alice.post(`/api/projects/${project.id}/api-keys`, { name: "sdk" });
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const created = (await res.json()) as { key: string; prefix: string };
    expect(created.key.startsWith(`${created.prefix}_`)).toBe(true);

    const listed = await (await alice.get(`/api/projects/${project.id}/api-keys`)).text();
    expect(listed).not.toContain(created.key);
    expect(listed).not.toContain("hash");

    const rows = await database.sql`select * from api_keys`;
    // The secret is everything after the prefix; it may itself contain "_".
    const secret = created.key.slice(created.prefix.length + 1);
    expect(secret).toHaveLength(43);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  test("revoking is idempotent and a revoked key stops authenticating", async () => {
    const project = await alice.createProject();
    const key = await alice.createKey(project.id);
    const ingest = () =>
      app.request("/v1/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
        body: JSON.stringify({ sdk: { name: "t", version: "1" } }),
      });
    expect((await ingest()).status).toBe(400); // authenticated, then rejected as an empty batch

    const first = await alice.post(`/api/projects/${project.id}/api-keys/${key.id}/revoke`);
    const second = await alice.post(`/api/projects/${project.id}/api-keys/${key.id}/revoke`);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const revokedAt = ((await first.json()) as { revoked_at: string }).revoked_at;
    expect(((await second.json()) as { revoked_at: string }).revoked_at).toBe(revokedAt);

    expect((await ingest()).status).toBe(401);
  });
});
