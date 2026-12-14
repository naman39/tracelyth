import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { POLICY_LIMITS } from "@tracelyth/shared";
import type { createDatabase } from "../src/db/client";
import { connectTestDatabase, databaseUrl, makeApp, TestClient, truncateAll } from "./helpers";

const toolPolicy = {
  name: "restricted-tools",
  type: "tool_access",
  config: { allow: ["search_public_documents"] },
};
const resourcePolicy = {
  name: "no-internal-documents",
  type: "resource_access",
  mode: "monitor",
  config: { deny: ["internal:**"], severity: "critical" },
};

type PolicyDto = { id: string; name: string; version: number; enabled: boolean; mode: string };

describe.skipIf(!databaseUrl)("policies", () => {
  let database: ReturnType<typeof createDatabase>;
  let app: ReturnType<typeof makeApp>;
  let alice: TestClient;
  let bob: TestClient;
  let projectA: string;
  let projectB: string;
  let keyA: string;
  let keyB: string;

  const patch = (client: TestClient, path: string, body: unknown) =>
    client.request("PATCH", path, body);
  const sdkGet = (key: string, headers: Record<string, string> = {}) =>
    app.request("/v1/policies", { headers: { Authorization: `Bearer ${key}`, ...headers } });
  const create = async (body: unknown, client = alice, project = projectA) => {
    const res = await client.post(`/api/projects/${project}/policies`, body);
    return { res, body: (await res.json()) as PolicyDto };
  };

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
    projectA = (await alice.createProject("a")).id;
    projectB = (await bob.createProject("b")).id;
    keyA = (await alice.createKey(projectA)).key;
    keyB = (await bob.createKey(projectB)).key;
  });
  afterAll(async () => {
    await database?.close();
  });

  test("create fills defaults and lists policies by name", async () => {
    const created = await create(toolPolicy);
    expect(created.res.status).toBe(201);
    expect(created.body).toMatchObject({
      name: "restricted-tools",
      type: "tool_access",
      mode: "enforce",
      enabled: true,
      version: 1,
      config: { allow: ["search_public_documents"], deny: [], default: "allow", severity: "high" },
    });
    await create(resourcePolicy);
    const list = await alice.get(`/api/projects/${projectA}/policies`);
    const { data } = (await list.json()) as { data: PolicyDto[] };
    expect(data.map((p) => p.name)).toEqual(["no-internal-documents", "restricted-tools"]);
  });

  test("invalid policies are rejected without echoing values", async () => {
    const res = await alice.post(`/api/projects/${projectA}/policies`, {
      name: "bad",
      type: "tool_access",
      config: { deny: "secret-value-123" },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("secret-value-123");

    const unknownType = await alice.post(`/api/projects/${projectA}/policies`, {
      name: "bad",
      type: "rate_limit",
      config: {},
    });
    expect(unknownType.status).toBe(400);
  });

  test("duplicate names conflict; the per-project limit is enforced", async () => {
    await create(toolPolicy);
    expect((await create(toolPolicy)).res.status).toBe(409);

    // The same name is fine in another project.
    expect((await create(toolPolicy, bob, projectB)).res.status).toBe(201);

    for (let i = 1; i < POLICY_LIMITS.maxPoliciesPerProject; i++) {
      const { res } = await create({ ...toolPolicy, name: `p-${i}` });
      expect(res.status).toBe(201);
    }
    expect((await create({ ...toolPolicy, name: "one-too-many" })).res.status).toBe(409);
  });

  test("patch bumps the version only when something changes", async () => {
    const { body: policy } = await create(toolPolicy);
    const path = `/api/projects/${projectA}/policies/${policy.id}`;

    const disabled = await patch(alice, path, { enabled: false });
    expect(((await disabled.json()) as PolicyDto).version).toBe(2);

    const same = await patch(alice, path, { enabled: false });
    expect(((await same.json()) as PolicyDto).version).toBe(2);

    const reconfigured = await patch(alice, path, { config: { deny: ["send_email"] } });
    expect(await reconfigured.json()).toMatchObject({
      version: 3,
      config: { allow: [], deny: ["send_email"], default: "allow", severity: "high" },
    });

    // Config is validated against the stored type, and the type cannot change.
    const wrongShape = await patch(alice, path, { config: { tools: ["*"] } });
    expect(wrongShape.status).toBe(400);
    const typeChange = await patch(alice, path, { type: "resource_access" });
    expect(typeChange.status).toBe(400);
    const empty = await patch(alice, path, {});
    expect(empty.status).toBe(400);
  });

  test("policies of another tenant are invisible", async () => {
    const { body: policy } = await create(toolPolicy);
    expect((await bob.get(`/api/projects/${projectA}/policies`)).status).toBe(404);
    expect((await bob.post(`/api/projects/${projectA}/policies`, resourcePolicy)).status).toBe(404);
    expect(
      (await patch(bob, `/api/projects/${projectA}/policies/${policy.id}`, { enabled: false }))
        .status,
    ).toBe(404);
    // Bob's own project with Alice's policy ID.
    expect(
      (await patch(bob, `/api/projects/${projectB}/policies/${policy.id}`, { enabled: false }))
        .status,
    ).toBe(404);
    expect(
      (await patch(alice, `/api/projects/${projectA}/policies/not-a-uuid`, { enabled: false }))
        .status,
    ).toBe(404);
  });

  test("policy writes require a session and a same-origin request", async () => {
    const anonymous = new TestClient(app);
    expect((await anonymous.get(`/api/projects/${projectA}/policies`)).status).toBe(401);
    const crossSite = await alice.request(
      "POST",
      `/api/projects/${projectA}/policies`,
      toolPolicy,
      {
        Origin: "https://evil.example",
      },
    );
    expect(crossSite.status).toBe(403);
  });

  test("GET /v1/policies serves enabled policies of the key's project with an ETag", async () => {
    const { body: tool } = await create(toolPolicy);
    await create(resourcePolicy);
    await create({ ...toolPolicy, name: "bob-only" }, bob, projectB);

    const res = await sdkGet(keyA);
    expect(res.status).toBe(200);
    const etag = res.headers.get("etag");
    expect(etag).toBe('"rev-2"');
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const body = (await res.json()) as { revision: number; policies: { name: string }[] };
    expect(body.revision).toBe(2);
    expect(body.policies.map((p) => p.name)).toEqual(["no-internal-documents", "restricted-tools"]);
    expect(Object.keys(body.policies[0] ?? {}).sort()).toEqual([
      "config",
      "id",
      "mode",
      "name",
      "type",
      "version",
    ]);

    // Unchanged: 304 with no body, also for weak and listed tags.
    for (const header of [etag ?? "", `W/${etag}`, `"rev-0", ${etag}`]) {
      const cached = await sdkGet(keyA, { "If-None-Match": header });
      expect(cached.status).toBe(304);
      expect(await cached.text()).toBe("");
    }

    // Disabling a policy changes the revision and removes it from the served set.
    await patch(alice, `/api/projects/${projectA}/policies/${tool.id}`, { enabled: false });
    const changed = await sdkGet(keyA, { "If-None-Match": etag ?? "" });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).toBe('"rev-3"');
    const after = (await changed.json()) as { policies: { name: string }[] };
    expect(after.policies.map((p) => p.name)).toEqual(["no-internal-documents"]);

    // Bob's key sees only Bob's project.
    const bobs = (await (await sdkGet(keyB)).json()) as { policies: { name: string }[] };
    expect(bobs.policies.map((p) => p.name)).toEqual(["bob-only"]);
  });

  test("GET /v1/policies requires a valid key", async () => {
    expect((await app.request("/v1/policies")).status).toBe(401);
    expect((await sdkGet(`tlk_AAAAAAAA_${"a".repeat(43)}`)).status).toBe(401);
  });

  test("an empty project serves revision 0 and no policies", async () => {
    const res = await sdkGet(keyA);
    expect(res.headers.get("etag")).toBe('"rev-0"');
    expect(await res.json()).toEqual({ revision: 0, policies: [] });
  });
});
