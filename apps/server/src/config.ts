import { z } from "zod";

const booleanFromEnv = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((value) => value === "true" || value === "1");

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    DATABASE_URL: z
      .string()
      .min(1, "DATABASE_URL is required")
      .refine((value) => /^postgres(ql)?:\/\//.test(value), "must be a postgres:// URL"),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    /** Origin the dashboard is served from, e.g. https://tracelyth.example. Used for CSRF checks. */
    APP_ORIGIN: z.url().optional(),
    /** Directory holding the built web app. When unset, the server serves only the APIs. */
    WEB_DIST_DIR: z.string().min(1).optional(),
    MIGRATE_ON_START: booleanFromEnv,
    /** Sign-up requires this code. When unset, sign-up is disabled entirely. */
    SIGNUP_INVITE_CODE: z.string().min(8, "must be at least 8 characters").optional(),
    /** Set when running behind a reverse proxy that appends X-Forwarded-For. */
    TRUST_PROXY: booleanFromEnv,
    SESSION_TTL_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(24 * 7),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !env.APP_ORIGIN) {
      ctx.addIssue({ code: "custom", path: ["APP_ORIGIN"], message: "required in production" });
    }
  });

export type Config = z.infer<typeof envSchema>;

/**
 * Parses configuration from environment variables. Throws with a list of the
 * offending variable names only, so secret values never reach the logs.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return parsed.data;
}
