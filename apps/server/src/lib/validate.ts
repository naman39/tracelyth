import type { Context } from "hono";
import type { z } from "zod";
import { AppError } from "./errors";

const MAX_DETAILS = 20;

/** Converts Zod issues to client-safe details: paths and messages only, never the offending values. */
export function issueDetails(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.slice(0, MAX_DETAILS).map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new AppError("validation_failed", "Body is not valid JSON");
  }
}

export function parseWith<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(
      "validation_failed",
      "Request failed validation",
      issueDetails(result.error),
    );
  }
  return result.data;
}

export async function parseBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  return parseWith(schema, await readJson(c));
}

/** Postgres unique-violation detection that works whether or not the driver error is wrapped. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (typeof current === "object" && (current as { code?: unknown }).code === "23505") {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
