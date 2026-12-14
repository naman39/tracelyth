import type { ErrorCode, ErrorResponse } from "@tracelyth/shared";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const STATUS_BY_CODE: Record<ErrorCode, ContentfulStatusCode> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  conflict: 409,
  internal: 500,
  unavailable: 503,
};

/** An error that is safe to show to the client: its message must never contain secrets or internals. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown[],
  ) {
    super(message);
    this.name = "AppError";
  }

  get status(): ContentfulStatusCode {
    return STATUS_BY_CODE[this.code];
  }
}

export function errorBody(
  code: ErrorCode,
  message: string,
  requestId: string,
  details?: unknown[],
): ErrorResponse {
  return {
    error: { code, message, request_id: requestId, ...(details ? { details } : {}) },
  };
}
