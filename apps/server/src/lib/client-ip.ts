import type { Context } from "hono";

interface BunServerLike {
  requestIP?: (request: Request) => { address: string } | null;
}

/**
 * Best-effort client address for rate limiting (never for authorisation).
 * With `trustProxy`, uses the last X-Forwarded-For entry: the one appended by our
 * own proxy, which a client cannot forge. Otherwise uses the socket address.
 */
export function clientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = c.req.header("x-forwarded-for");
    const last = forwarded?.split(",").at(-1)?.trim();
    if (last) return last;
  }
  const server = c.env as BunServerLike | undefined;
  return server?.requestIP?.(c.req.raw)?.address ?? "unknown";
}
