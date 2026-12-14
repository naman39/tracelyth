import { describe, expect, test } from "bun:test";
import { spanIdSchema, traceIdSchema } from "./ids";

describe("trace and span IDs", () => {
  test("accept lowercase hex of the right length", () => {
    expect(traceIdSchema.safeParse("4bf92f3577b34da6a3ce929d0e0e4736").success).toBe(true);
    expect(spanIdSchema.safeParse("00f067aa0ba902b7").success).toBe(true);
  });

  test("reject all-zero, uppercase, wrong length and non-hex", () => {
    for (const bad of [
      "0".repeat(32),
      "4BF92F3577B34DA6A3CE929D0E0E4736",
      "4bf92f",
      "z".repeat(32),
    ]) {
      expect(traceIdSchema.safeParse(bad).success).toBe(false);
    }
    expect(spanIdSchema.safeParse("0".repeat(16)).success).toBe(false);
  });
});
