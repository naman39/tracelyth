import { describe, expect, test } from "bun:test";
import {
  generateApiKey,
  hashPresentedApiKey,
  randomBase62,
  safeEqual,
  sha256,
} from "../src/lib/crypto";
import { createRateLimiter } from "../src/lib/rate-limit";
import { makeApp, TEST_ORIGIN, testConfig } from "./helpers";

describe("API keys", () => {
  test("have the documented format and a stable hash", () => {
    const { key, prefix, hash } = generateApiKey();
    expect(key).toMatch(/^tlk_[A-Za-z0-9]{8}_[A-Za-z0-9_-]{43}$/);
    expect(key.startsWith(`${prefix}_`)).toBe(true);
    expect(hash.equals(sha256(key))).toBe(true);
    expect(hashPresentedApiKey(key)?.equals(hash)).toBe(true);
  });

  test("are unique", () => {
    const keys = new Set(Array.from({ length: 200 }, () => generateApiKey().key));
    expect(keys.size).toBe(200);
  });

  test("malformed presented keys are rejected before any lookup", () => {
    for (const bad of ["", "tlk_", "Bearer x", `tlk_short_${"a".repeat(43)}`, "x".repeat(60)]) {
      expect(hashPresentedApiKey(bad)).toBeNull();
    }
  });

  test("randomBase62 only uses base62 characters", () => {
    expect(randomBase62(500)).toMatch(/^[A-Za-z0-9]{500}$/);
  });

  test("safeEqual compares strings of any length", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
    expect(safeEqual("", "")).toBe(true);
  });
});

describe("rate limiter", () => {
  test("allows up to the limit per window, then refuses with Retry-After", () => {
    let now = 0;
    const limiter = createRateLimiter({ limit: 3, windowMs: 10_000, now: () => now });
    expect([1, 2, 3].map(() => limiter.consume("a").allowed)).toEqual([true, true, true]);
    const refused = limiter.consume("a");
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(10);
    expect(limiter.consume("b").allowed).toBe(true);
    now = 10_000;
    expect(limiter.consume("a").allowed).toBe(true);
  });

  test("memory stays bounded under many distinct keys", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, maxKeys: 100 });
    for (let i = 0; i < 10_000; i++) limiter.consume(`k${i}`);
    // The most recent key must still be tracked: a second hit is refused.
    expect(limiter.consume("k9999").allowed).toBe(false);
  });
});

describe("request guards that act before the database", () => {
  test("state-changing dashboard requests without our Origin are rejected", async () => {
    const app = makeApp();
    for (const origin of [undefined, "https://evil.example", "null"]) {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
        body: JSON.stringify({ email: "a@b.co", password: "x" }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "forbidden" } });
    }
  });

  test("APP_ORIGIN, when set, is the only accepted Origin", async () => {
    const app = makeApp({ config: { ...testConfig, APP_ORIGIN: "https://app.example" } });
    const res = await app.request("/api/auth/logout", {
      method: "POST",
      headers: { Origin: TEST_ORIGIN },
    });
    expect(res.status).toBe(403);
  });

  test("ingest without a well-formed API key is rejected without a lookup", async () => {
    const app = makeApp();
    for (const authorization of [undefined, "Basic abc", "Bearer ", "Bearer not-a-key"]) {
      const res = await app.request("/v1/ingest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: "{}",
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({
        error: { code: "unauthorized", message: "Missing or invalid API key" },
      });
    }
  });
});
