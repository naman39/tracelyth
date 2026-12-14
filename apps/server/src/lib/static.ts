import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { MiddlewareHandler } from "hono";

/** Paths that belong to the APIs and must never fall through to the SPA. */
const API_PREFIXES = ["/api/", "/v1/"];
const API_EXACT = new Set(["/api", "/v1", "/healthz"]);

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Serves the built single-page app from `distDir`. Unknown paths without a
 * file extension get index.html so client-side routes work. Paths are
 * resolved inside `distDir`; anything that would escape it is not served.
 */
export function serveSpa(distDir: string): MiddlewareHandler {
  const root = resolve(distDir);
  const indexPath = resolve(root, "index.html");

  return async (c, next) => {
    const path = c.req.path;
    if (
      (c.req.method !== "GET" && c.req.method !== "HEAD") ||
      API_EXACT.has(path) ||
      API_PREFIXES.some((prefix) => path.startsWith(prefix))
    ) {
      return next();
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return next();
    }
    if (decoded.includes("\0")) return next();

    const candidate = resolve(root, `.${decoded}`);
    const insideRoot = candidate === root || candidate.startsWith(root + sep);
    if (insideRoot && candidate !== root && (await isFile(candidate))) {
      const immutable = decoded.startsWith("/assets/");
      return new Response(Bun.file(candidate), {
        headers: {
          "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        },
      });
    }

    const looksLikeFile = /\.[a-z0-9]+$/i.test(decoded);
    if (!looksLikeFile && (await isFile(indexPath))) {
      return new Response(Bun.file(indexPath), {
        headers: { "Cache-Control": "no-cache", "Content-Type": "text/html; charset=utf-8" },
      });
    }
    return next();
  };
}
