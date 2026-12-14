/**
 * Security policy contracts: the dashboard API (/api/projects/:id/policies) and the SDK
 * endpoint (GET /v1/policies). Policies are evaluated in the SDK (decision D2); the server
 * only validates, stores and serves them. Semantics: docs/sdk/policies.md and
 * spec/policy-vectors.json.
 */
import { z } from "zod";
import { ENFORCEMENT_MODES, POLICY_TYPES, SEVERITIES } from "./ingest";

export const POLICY_LIMITS = {
  maxPoliciesPerProject: 50,
  maxPatterns: 100,
  maxPatternLength: 200,
  maxNameLength: 100,
} as const;

/** Names beginning with this are reserved for decisions the SDK makes without a policy. */
export const BUILTIN_POLICY_PREFIX = "builtin:";

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * A tool-name or resource glob. `*` matches within one `/`-separated segment and `**` across
 * segments. Everything else is literal.
 */
export const patternSchema = z
  .string()
  .min(1)
  .max(POLICY_LIMITS.maxPatternLength)
  .refine((value) => value === value.trim(), "must not start or end with whitespace")
  .refine((value) => !hasControlCharacters(value), "must not contain control characters");

const patterns = z.array(patternSchema).max(POLICY_LIMITS.maxPatterns);

export const toolAccessConfigSchema = z.strictObject({
  /** Tools explicitly allowed. A restricted tool runs only if an enforce-mode policy allows it. */
  allow: patterns.default([]),
  /** Tools always denied. Deny beats allow. */
  deny: patterns.default([]),
  /** What happens to a tool matched by neither list. "deny" turns `allow` into an allowlist. */
  default: z.enum(["allow", "deny"]).default("allow"),
  severity: z.enum(SEVERITIES).default("high"),
});
export type ToolAccessConfig = z.infer<typeof toolAccessConfigSchema>;

export const resourceAccessConfigSchema = z.strictObject({
  /** Tools this policy applies to. */
  tools: z.array(patternSchema).min(1).max(POLICY_LIMITS.maxPatterns).default(["*"]),
  /** Resources always denied. Deny beats allow. */
  deny: patterns.default([]),
  /** When non-empty, an allowlist: other resources are denied. */
  allow: patterns.default([]),
  severity: z.enum(SEVERITIES).default("high"),
});
export type ResourceAccessConfig = z.infer<typeof resourceAccessConfigSchema>;

export const POLICY_CONFIG_SCHEMAS = {
  tool_access: toolAccessConfigSchema,
  resource_access: resourceAccessConfigSchema,
} as const;

export const policyNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(POLICY_LIMITS.maxNameLength)
  .refine((value) => !hasControlCharacters(value), "must not contain control characters")
  .refine(
    (value) => !value.toLowerCase().startsWith(BUILTIN_POLICY_PREFIX),
    `names starting with "${BUILTIN_POLICY_PREFIX}" are reserved`,
  );

const common = {
  name: policyNameSchema,
  mode: z.enum(ENFORCEMENT_MODES).default("enforce"),
  enabled: z.boolean().default(true),
};

export const createPolicyRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...common, type: z.literal("tool_access"), config: toolAccessConfigSchema }),
  z.strictObject({
    ...common,
    type: z.literal("resource_access"),
    config: resourceAccessConfigSchema,
  }),
]);
export type CreatePolicyRequest = z.infer<typeof createPolicyRequestSchema>;

/** `config` is validated against the stored policy's type by the server. */
export const updatePolicyRequestSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    mode: z.enum(ENFORCEMENT_MODES).optional(),
    config: z.unknown().optional(),
  })
  .refine(
    (body) => body.enabled !== undefined || body.mode !== undefined || body.config !== undefined,
    "provide at least one of enabled, mode or config",
  );
export type UpdatePolicyRequest = z.infer<typeof updatePolicyRequestSchema>;

export const policySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(POLICY_TYPES),
  mode: z.enum(ENFORCEMENT_MODES),
  enabled: z.boolean(),
  version: z.number().int().min(1),
  config: z.record(z.string(), z.unknown()),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Policy = z.infer<typeof policySchema>;

/** One policy as served to SDKs. Only enabled policies are served. */
export const sdkPolicySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(POLICY_TYPES),
  mode: z.enum(ENFORCEMENT_MODES),
  version: z.number().int().min(1),
  config: z.record(z.string(), z.unknown()),
});
export type SdkPolicy = z.infer<typeof sdkPolicySchema>;

export const policiesResponseSchema = z.object({
  /** Increases on every policy change in the project; also sent as the ETag. */
  revision: z.number().int().min(0),
  policies: z.array(sdkPolicySchema),
});
export type PoliciesResponse = z.infer<typeof policiesResponseSchema>;
