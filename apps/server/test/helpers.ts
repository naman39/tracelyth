import { type AppDeps, createApp } from "../src/app";
import { createDatabase, type Database } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { createLogger } from "../src/lib/logger";

export const TEST_ORIGIN = "http://localhost";
export const INVITE_CODE = "test-invite-code";
export const silentLogger = createLogger("error", () => {});

export const testConfig: AppDeps["config"] = {
  NODE_ENV: "test",
  WEB_DIST_DIR: undefined,
  APP_ORIGIN: undefined,
  SIGNUP_INVITE_CODE: INVITE_CODE,
  TRUST_PROXY: false,
  SESSION_TTL_HOURS: 24,
};

/** For tests that never reach the database. Any query would throw. */
const noDatabase = new Proxy({} as Database, {
  get() {
    throw new Error("this test app has no database");
  },
});

export function makeApp(overrides: Partial<AppDeps> = {}) {
  return createApp({
    config: testConfig,
    db: noDatabase,
    logger: silentLogger,
    version: "0.0.0-test",
    checkDatabase: async () => true,
    ...overrides,
  });
}

export const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
  console.warn("TEST_DATABASE_URL not set: skipping database integration tests");
}

let migrated: Promise<void> | null = null;

/**
 * Connects to TEST_DATABASE_URL, rebuilding the schema from the migrations once per test run.
 * Only call when `databaseUrl` is set. The database is wiped: never point it at real data.
 */
export async function connectTestDatabase() {
  const url = databaseUrl as string;
  migrated ??= (async () => {
    const admin = createDatabase(url, { maxConnections: 1 });
    await admin.sql.unsafe(
      "drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;",
    );
    await admin.close();
    await runMigrations(url);
  })();
  await migrated;
  return createDatabase(url, { maxConnections: 4 });
}

export async function truncateAll(database: ReturnType<typeof createDatabase>) {
  await database.sql.unsafe(
    "truncate incident_analyses, security_incidents, security_policies, spans, traces, api_keys, projects, sessions, users restart identity cascade",
  );
}

type App = ReturnType<typeof makeApp>;

/** Small HTTP client for the dashboard API that carries the session cookie and Origin header. */
export class TestClient {
  cookie: string | null = null;
  constructor(readonly app: App) {}

  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await this.app.request(path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(method === "GET" ? {} : { Origin: TEST_ORIGIN }),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";")[0] ?? "";
      this.cookie = pair.endsWith("=") ? null : pair;
    }
    return res;
  }

  get(path: string) {
    return this.request("GET", path);
  }
  post(path: string, body?: unknown, headers?: Record<string, string>) {
    return this.request("POST", path, body, headers);
  }

  async signup(email: string, password = "correct horse battery") {
    const res = await this.post("/api/auth/signup", { email, password, invite_code: INVITE_CODE });
    if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { user: { id: string; email: string } }).user;
  }

  async createProject(name = "demo") {
    const res = await this.post("/api/projects", { name });
    if (res.status !== 201) throw new Error(`create project failed: ${res.status}`);
    return (await res.json()) as { id: string; name: string };
  }

  async createKey(projectId: string, name = "sdk") {
    const res = await this.post(`/api/projects/${projectId}/api-keys`, { name });
    if (res.status !== 201) throw new Error(`create key failed: ${res.status}`);
    return (await res.json()) as { id: string; key: string; prefix: string };
  }
}
