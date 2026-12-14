import { describe, expect, test } from "bun:test";
import { analysisProvider, loadConfig } from "../src/config";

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

  test("AI write-ups are off unless a key or the provider is set", () => {
    expect(analysisProvider(loadConfig(base))).toBe("off");
    expect(analysisProvider(loadConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-test" }))).toBe(
      "anthropic",
    );
    expect(analysisProvider(loadConfig({ ...base, ANALYSIS_PROVIDER: "anthropic" }))).toBe(
      "anthropic",
    );
    expect(
      analysisProvider(
        loadConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-test", ANALYSIS_PROVIDER: "off" }),
      ),
    ).toBe("off");
    expect(loadConfig(base).ANALYSIS_MODEL).toBe("claude-opus-5-5");
  });

  test("treats empty variables as unset", () => {
    const config = loadConfig({
      ...base,
      ANTHROPIC_API_KEY: "",
      SIGNUP_INVITE_CODE: "",
      APP_ORIGIN: "  ",
      PORT: "",
    });
    expect(config.ANTHROPIC_API_KEY).toBeUndefined();
    expect(config.SIGNUP_INVITE_CODE).toBeUndefined();
    expect(config.APP_ORIGIN).toBeUndefined();
    expect(config.PORT).toBe(4000);
    expect(analysisProvider(config)).toBe("off");
    expect(() => loadConfig({ DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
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
