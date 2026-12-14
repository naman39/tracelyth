import { describe, expect, test } from "bun:test";
import vectors from "../../../spec/policy-vectors.json";
import {
  createPolicyRequestSchema,
  POLICY_CONFIG_SCHEMAS,
  patternSchema,
  updatePolicyRequestSchema,
} from "./policy";

type VectorPolicy = { name: string; type: string; mode: string; config: unknown };

describe("policy schemas against the shared vectors", () => {
  // Vector policies are in the served shape; keep only the fields a create request carries.
  const policies = vectors.evaluation.flatMap((v) =>
    ((v.policies ?? []) as VectorPolicy[]).map(({ name, type, mode, config }) => ({
      name,
      type,
      mode,
      config,
    })),
  );
  const broken = new Set(
    vectors.evaluation
      .filter((v) => v.expect.rule === "evaluation_error")
      .flatMap((v) => (v.policies ?? []).map((p) => p.name)),
  );

  test("the server accepts every well-formed vector policy", () => {
    for (const policy of policies.filter((p) => !broken.has(p.name))) {
      const result = createPolicyRequestSchema.safeParse(policy);
      expect(result.success, policy.name).toBe(true);
    }
  });

  test("the server rejects every policy the SDK treats as malformed", () => {
    for (const policy of policies.filter((p) => broken.has(p.name))) {
      expect(createPolicyRequestSchema.safeParse(policy).success, policy.name).toBe(false);
    }
  });
});

describe("policy schemas", () => {
  test("defaults are filled in", () => {
    const parsed = createPolicyRequestSchema.parse({
      name: "  restricted-tools ",
      type: "tool_access",
      config: {},
    });
    expect(parsed).toEqual({
      name: "restricted-tools",
      type: "tool_access",
      mode: "enforce",
      enabled: true,
      config: { allow: [], deny: [], default: "allow", severity: "high" },
    });
    expect(POLICY_CONFIG_SCHEMAS.resource_access.parse({})).toEqual({
      tools: ["*"],
      deny: [],
      allow: [],
      severity: "high",
    });
  });

  test("reserved names, control characters and oversized lists are rejected", () => {
    const base = { type: "tool_access", config: {} };
    expect(createPolicyRequestSchema.safeParse({ ...base, name: "builtin:x" }).success).toBe(false);
    expect(createPolicyRequestSchema.safeParse({ ...base, name: "a\u0007b" }).success).toBe(false);
    expect(
      createPolicyRequestSchema.safeParse({ ...base, name: "x", project_id: "p" }).success,
    ).toBe(false);
    const many = Array.from({ length: 101 }, (_, i) => `tool_${i}`);
    expect(
      createPolicyRequestSchema.safeParse({ ...base, name: "x", config: { deny: many } }).success,
    ).toBe(false);
  });

  test("patterns", () => {
    expect(patternSchema.safeParse("internal:**").success).toBe(true);
    expect(patternSchema.safeParse("").success).toBe(false);
    expect(patternSchema.safeParse(" internal:**").success).toBe(false);
    expect(patternSchema.safeParse("a\nb").success).toBe(false);
    expect(patternSchema.safeParse("x".repeat(201)).success).toBe(false);
  });

  test("an update must change something", () => {
    expect(updatePolicyRequestSchema.safeParse({}).success).toBe(false);
    expect(updatePolicyRequestSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(updatePolicyRequestSchema.safeParse({ type: "resource_access" }).success).toBe(false);
  });
});
