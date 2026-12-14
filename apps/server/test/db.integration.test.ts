/**
 * Runs against a real PostgreSQL database named by TEST_DATABASE_URL.
 * The database is wiped and migrated from scratch, so never point this at data you need.
 * CI always sets TEST_DATABASE_URL; locally the suite is skipped (with a warning) when it is absent.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDatabase } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.warn("TEST_DATABASE_URL not set: skipping database integration tests");
}

describe.skipIf(!url)("database schema", () => {
  const database = createDatabase(url ?? "postgres://unused", { maxConnections: 2 });
  const { sql } = database;

  beforeAll(async () => {
    await sql.unsafe(
      "drop schema if exists public cascade; drop schema if exists drizzle cascade;",
    );
    await sql.unsafe("create schema public;");
    await runMigrations(url as string);
  });

  afterAll(async () => {
    await database.close();
  });

  test("migrations create every table", async () => {
    const rows = await sql<{ table_name: string }[]>`
      select table_name from information_schema.tables
      where table_schema = 'public' order by table_name`;
    expect(rows.map((r) => r.table_name)).toEqual([
      "api_keys",
      "incident_analyses",
      "projects",
      "security_incidents",
      "security_policies",
      "sessions",
      "spans",
      "traces",
      "users",
    ]);
  });

  test("migrations are idempotent", async () => {
    await runMigrations(url as string);
  });

  test("ping reports the database as reachable", async () => {
    expect(await database.ping()).toBe(true);
  });

  test("constraints reject malformed telemetry identifiers and duplicate emails", async () => {
    const [user] = await sql<{ id: string }[]>`
      insert into users (email, password_hash) values ('Dev@Example.com', 'x') returning id`;
    await expect(
      sql`insert into users (email, password_hash) values ('dev@example.com', 'x')`,
    ).rejects.toThrow();

    const [project] = await sql<{ id: string }[]>`
      insert into projects (owner_id, name) values (${user?.id ?? ""}, 'demo') returning id`;
    await expect(
      sql`insert into traces (project_id, trace_id, started_at)
          values (${project?.id ?? ""}, 'NOT-HEX', now())`,
    ).rejects.toThrow();

    const [trace] = await sql<{ id: string }[]>`
      insert into traces (project_id, trace_id, started_at)
      values (${project?.id ?? ""}, ${"a".repeat(32)}, now()) returning id`;
    await expect(
      sql`insert into traces (project_id, trace_id, started_at)
          values (${project?.id ?? ""}, ${"a".repeat(32)}, now())`,
    ).rejects.toThrow();

    await expect(
      sql`insert into spans (project_id, trace_pk, span_id, name, kind, status,
                             started_at, ended_at, duration_ms)
          values (${project?.id ?? ""}, ${trace?.id ?? ""}, ${"b".repeat(16)}, 's', 'tool', 'ok',
                  now(), now() - interval '1 second', 0)`,
    ).rejects.toThrow();
  });

  test("deleting a project cascades to its telemetry", async () => {
    const [user] = await sql<{ id: string }[]>`
      insert into users (email, password_hash) values ('cascade@example.com', 'x') returning id`;
    const [project] = await sql<{ id: string }[]>`
      insert into projects (owner_id, name) values (${user?.id ?? ""}, 'p') returning id`;
    const [trace] = await sql<{ id: string }[]>`
      insert into traces (project_id, trace_id, started_at)
      values (${project?.id ?? ""}, ${"c".repeat(32)}, now()) returning id`;
    await sql`insert into spans (project_id, trace_pk, span_id, name, kind, status,
                                 started_at, ended_at, duration_ms)
              values (${project?.id ?? ""}, ${trace?.id ?? ""}, ${"d".repeat(16)}, 's', 'tool', 'ok',
                      now(), now(), 0)`;

    await sql`delete from projects where id = ${project?.id ?? ""}`;
    const [{ count } = { count: -1 }] = await sql<{ count: number }[]>`
      select count(*)::int as count from spans where trace_pk = ${trace?.id ?? ""}`;
    expect(count).toBe(0);

    await expect(sql`delete from users where id = ${user?.id ?? ""}`).resolves.toBeDefined();
  });
});
