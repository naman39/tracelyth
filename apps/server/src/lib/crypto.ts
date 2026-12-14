import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Uniformly random base62 string, using rejection sampling to avoid modulo bias. */
export function randomBase62(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) out += BASE62[byte % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function sha256Hex(value: string): string {
  return sha256(value).toString("hex");
}

/** Constant-time comparison of two strings of possibly different lengths. */
export function safeEqual(a: string, b: string): boolean {
  const left = sha256(a);
  const right = sha256(b);
  return timingSafeEqual(left, right);
}

// ---------------------------------------------------------------- API keys

const API_KEY_PATTERN = /^tlk_([A-Za-z0-9]{8})_([A-Za-z0-9_-]{43})$/;

export interface GeneratedApiKey {
  /** Full secret, shown to the user exactly once. */
  key: string;
  /** Non-secret identifier stored and displayed, e.g. tlk_7Hq2Kx9p. */
  prefix: string;
  /** SHA-256 of the full key; the only form stored. */
  hash: Buffer;
}

/**
 * Keys carry 256 bits of randomness, so a fast hash is sufficient: brute force is infeasible,
 * and a slow password hash would add latency to every ingest request.
 */
export function generateApiKey(): GeneratedApiKey {
  const prefix = `tlk_${randomBase62(8)}`;
  const key = `${prefix}_${randomToken(32)}`;
  return { key, prefix, hash: sha256(key) };
}

/** Returns the hash to look up, or null if the value cannot be a Tracelyth key. */
export function hashPresentedApiKey(value: string): Buffer | null {
  return API_KEY_PATTERN.test(value) ? sha256(value) : null;
}
