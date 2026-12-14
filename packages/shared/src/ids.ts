import { z } from "zod";

/** OpenTelemetry-compatible identifiers: lowercase hex, not all zeros. */
export const TRACE_ID_PATTERN = /^(?!0{32})[0-9a-f]{32}$/;
export const SPAN_ID_PATTERN = /^(?!0{16})[0-9a-f]{16}$/;

export const traceIdSchema = z.string().regex(TRACE_ID_PATTERN, "must be 32 lowercase hex chars");
export const spanIdSchema = z.string().regex(SPAN_ID_PATTERN, "must be 16 lowercase hex chars");
