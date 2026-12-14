import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { createDatabase } from "../src/db/client";
import {
  connectTestDatabase,
  databaseUrl,
  INVITE_CODE,
  makeApp,
  TestClient,
  testConfig,
  truncateAll,
} from "./helpers";

describe.skipIf(!databaseUrl)("auth", () => {
  let database: ReturnType<typeof createDatabase>;
  const client = () => new TestClient(makeApp({ db: database.db }));

  beforeAll(async () => {
    database = await connectTestDatabase();
  });
  beforeEach(async () => {
    await truncateAll(database);
  });
  afterAll(async () => {
    await database.close();
  });

  test("sign-up creates a user, normalises the email and starts a session", async () => {
    const c = client();
    const res = await c.post("/api/auth/signup", {
      email: "  Dev@Example.COM ",
      password: "correct horse battery",
      invite_code: INVITE_CODE,
    });
    expect(res.status).toBe(201);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^tl_session=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(((await res.json()) as { user: { email: string } }).user.email).toBe("dev@example.com");

    const me = await c.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { email: "dev@example.com" } });
  });

  test("passwords and session tokens are never stored in plain form", async () => {
    const c = client();
    await c.signup("dev@example.com", "correct horse battery");
    const token = (c.cookie ?? "").split("=")[1] ?? "";
    const [user] = await database.sql<{ password_hash: string }[]>`select password_hash from users`;
    expect(user?.password_hash.startsWith("$argon2id$")).toBe(true);
    const [session] = await database.sql<{ id: string }[]>`select id from sessions`;
    expect(session?.id).toMatch(/^[0-9a-f]{64}$/);
    expect(session?.id).not.toBe(token);
  });

  test("sign-up requires the invite code, and is off when none is configured", async () => {
    const bad = await client().post("/api/auth/signup", {
      email: "a@example.com",
      password: "correct horse battery",
      invite_code: "wrong-code",
    });
    expect(bad.status).toBe(403);

    const closed = new TestClient(
      makeApp({ db: database.db, config: { ...testConfig, SIGNUP_INVITE_CODE: undefined } }),
    );
    const res = await closed.post("/api/auth/signup", {
      email: "a@example.com",
      password: "correct horse battery",
      invite_code: INVITE_CODE,
    });
    expect(res.status).toBe(403);
  });

  test("duplicate emails are rejected regardless of case", async () => {
    await client().signup("dev@example.com");
    const res = await client().post("/api/auth/signup", {
      email: "DEV@example.com",
      password: "another long password",
      invite_code: INVITE_CODE,
    });
    expect(res.status).toBe(409);
  });

  test("short passwords are rejected", async () => {
    const res = await client().post("/api/auth/signup", {
      email: "a@example.com",
      password: "short",
      invite_code: INVITE_CODE,
    });
    expect(res.status).toBe(400);
  });

  test("log-in failures look identical for a wrong password and an unknown email", async () => {
    await client().signup("dev@example.com", "correct horse battery");
    const wrong = await client().post("/api/auth/login", {
      email: "dev@example.com",
      password: "not the password",
    });
    const unknown = await client().post("/api/auth/login", {
      email: "nobody@example.com",
      password: "not the password",
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const body = (r: unknown) => (r as { error: { message: string } }).error.message;
    expect(body(await wrong.json())).toBe(body(await unknown.json()));
  });

  test("log-in, log-out, and the old session stops working", async () => {
    await client().signup("dev@example.com", "correct horse battery");
    const c = client();
    const login = await c.post("/api/auth/login", {
      email: "dev@example.com",
      password: "correct horse battery",
    });
    expect(login.status).toBe(200);
    const oldCookie = c.cookie;
    expect((await c.get("/api/auth/me")).status).toBe(200);

    expect((await c.post("/api/auth/logout")).status).toBe(204);
    const replay = await c.request("GET", "/api/auth/me", undefined, { Cookie: oldCookie ?? "" });
    expect(replay.status).toBe(401);
  });

  test("expired sessions are rejected", async () => {
    const c = client();
    await c.signup("dev@example.com");
    await database.sql`update sessions set expires_at = now() - interval '1 hour'`;
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });

  test("repeated log-in attempts for one email are rate limited", async () => {
    await client().signup("dev@example.com");
    const c = client();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const res = await c.post("/api/auth/login", { email: "dev@example.com", password: "nope" });
      statuses.push(res.status);
      if (res.status === 429) expect(res.headers.get("Retry-After")).toBeTruthy();
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
