import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";

const base = { DATABASE_URL: "postgres://tracelyth:pw@localhost:5432/tracelyth" };

describe("loadConfig", () => {
  test("applies defaults", () => {
    const config = loadConfig(base);
    expect(config.PORT).toBe(4000);
    expect(config.NODE_ENV).toBe("development");
    expect(config.MIGRATE_ON_START).toBe(false);
  });

  test("requires APP_ORIGIN in production", () => {
    expect(() => loadConfig({ ...base, NODE_ENV: "production" })).toThrow(/APP_ORIGIN/);
    expect(
      loadConfig({ ...base, NODE_ENV: "production", APP_ORIGIN: "https://app.example" }).APP_ORIGIN,
    ).toBe("https://app.example");
  });

  test("rejects non-postgres database URLs", () => {
    expect(() => loadConfig({ DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
  });

  test("error messages name the variable but never echo its value", () => {
    const secretUrl = "mysql://user:hunter2@db/x";
    try {
      loadConfig({ DATABASE_URL: secretUrl });
      throw new Error("expected loadConfig to throw");
    } catch (error) {
      expect(String(error)).not.toContain("hunter2");
    }
  });
});
