import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppDeps, createApp, INGEST_BODY_LIMIT_BYTES } from "../src/app";
import { AppError } from "../src/lib/errors";
import { createLogger } from "../src/lib/logger";

const silentLogger = createLogger("error", () => {});

function makeApp(overrides: Partial<AppDeps> = {}) {
  return createApp({
    config: { NODE_ENV: "test", WEB_DIST_DIR: undefined },
    logger: silentLogger,
    version: "0.0.0-test",
    checkDatabase: async () => true,
    ...overrides,
  });
}

describe("GET /healthz", () => {
  test("reports ok when the database answers", async () => {
    const res = await makeApp().request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok", version: "0.0.0-test" });
  });

  test("reports 503 degraded when the database does not answer", async () => {
    const res = await makeApp({ checkDatabase: async () => false }).request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ status: "degraded", database: "unavailable" });
  });
});

describe("cross-cutting behaviour", () => {
  test("every response carries a server-generated request ID, ignoring the client's", async () => {
    const res = await makeApp().request("/healthz", { headers: { "X-Request-Id": "forged" } });
    const id = res.headers.get("X-Request-Id");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(id).not.toBe("forged");
  });

  test("security headers are set", async () => {
    const res = await makeApp().request("/healthz");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Strict-Transport-Security")).toBeTruthy();
  });

  test("unknown routes return the standard error shape", async () => {
    const res = await makeApp().request("/api/nope");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string; request_id: string } };
    expect(body.error.code).toBe("not_found");
    expect(body.error.request_id).toBe(res.headers.get("X-Request-Id") ?? "missing");
  });

  test("writes without a JSON content type are rejected with 415", async () => {
    const res = await makeApp().request("/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "hello",
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ error: { code: "unsupported_media_type" } });
  });

  test("bodies over the ingest limit are rejected with 413", async () => {
    const res = await makeApp().request("/v1/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ blob: "x".repeat(INGEST_BODY_LIMIT_BYTES + 1) }),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: "payload_too_large" } });
  });

  test("unexpected errors return a generic 500 without internal details", async () => {
    const app = makeApp();
    app.get("/api/boom", () => {
      throw new Error("connection string postgres://user:secret@db/x");
    });
    const res = await app.request("/api/boom");
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toMatchObject({ error: { code: "internal" } });
  });

  test("AppError maps to its status and message", async () => {
    const app = makeApp();
    app.get("/api/conflict", () => {
      throw new AppError("conflict", "Already exists");
    });
    const res = await app.request("/api/conflict");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "conflict", message: "Already exists" },
    });
  });
});

describe("single-page app serving", () => {
  let dist: string;
  let outside: string;

  beforeAll(async () => {
    const base = await mkdtemp(join(tmpdir(), "tracelyth-spa-"));
    dist = join(base, "dist");
    outside = base;
    await mkdir(join(dist, "assets"), { recursive: true });
    await writeFile(join(dist, "index.html"), "<!doctype html><title>app</title>");
    await writeFile(join(dist, "assets", "app.js"), "console.log(1)");
    await writeFile(join(outside, "secret.txt"), "do not serve");
  });

  afterAll(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  const spaApp = () => makeApp({ config: { NODE_ENV: "test", WEB_DIST_DIR: dist } });

  test("serves built assets with long-lived caching", async () => {
    const res = await spaApp().request("/assets/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("immutable");
  });

  test("falls back to index.html for client-side routes", async () => {
    const res = await spaApp().request("/projects/abc/traces");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>app</title>");
  });

  test("never serves files outside the dist directory", async () => {
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const res = await spaApp().request(path);
      expect(await res.text()).not.toContain("do not serve");
    }
  });

  test("API paths are not swallowed by the SPA fallback", async () => {
    const res = await spaApp().request("/api/unknown");
    expect(res.status).toBe(404);
    expect(res.headers.get("Content-Type")).toContain("application/json");
  });

  test("missing files with an extension return 404, not index.html", async () => {
    const res = await spaApp().request("/assets/missing.js");
    expect(res.status).toBe(404);
  });
});
