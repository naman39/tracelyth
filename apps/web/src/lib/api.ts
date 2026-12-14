/** Typed client for the dashboard API. Responses are validated with the shared schemas. */
import { errorResponseSchema } from "@tracelyth/shared";
import type { z } from "zod";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown[] = [],
  ) {
    super(message);
  }
}

type Method = "GET" | "POST" | "PATCH";

export async function request<T extends z.ZodType>(
  method: Method,
  path: string,
  schema: T,
  body?: unknown,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "network", "Can't reach the Tracelyth server. Check it is running.");
  }
  if (res.status === 204) return schema.parse(undefined);
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = errorResponseSchema.safeParse(json);
    if (parsed.success) {
      const { code, message, details } = parsed.data.error;
      throw new ApiError(res.status, code, message, details ?? []);
    }
    throw new ApiError(res.status, "unknown", `The server answered ${res.status}.`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiError(
      res.status,
      "bad_response",
      "The server sent a response this page can't read.",
    );
  }
  return parsed.data;
}

export const api = {
  get: <T extends z.ZodType>(path: string, schema: T, signal?: AbortSignal) =>
    request("GET", path, schema, undefined, signal),
  post: <T extends z.ZodType>(path: string, schema: T, body?: unknown) =>
    request("POST", path, schema, body),
  patch: <T extends z.ZodType>(path: string, schema: T, body?: unknown) =>
    request("PATCH", path, schema, body),
};
