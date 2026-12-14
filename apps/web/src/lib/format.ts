/** Display formatting. Pure functions, covered by format.test.ts. */

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "–";
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} min ${seconds} s`;
}

export function formatCount(n: number): string {
  return new Intl.NumberFormat("en").format(n);
}

/** "14 Dec, 15:55:28" in the viewer's time zone; the full ISO time goes in a title. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

/** "3 min ago" for recent times, otherwise the formatted time. */
export function formatRelative(iso: string, now = Date.now()): string {
  const diff = now - new Date(iso).getTime();
  if (Number.isNaN(diff)) return iso;
  if (diff < 0) return formatTime(iso);
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return formatTime(iso);
}

export function shortId(id: string, length = 8): string {
  return id.length > length ? id.slice(0, length) : id;
}

/**
 * Recorded values as plain text. Strings are shown as they are; everything else is
 * pretty-printed JSON. The result is always rendered as text, never as HTML.
 */
export function recordedText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}

export const RULE_LABELS: Record<string, string> = {
  tool_denied: "tool is on a deny list",
  not_in_allowlist: "tool is not on the allowlist",
  resource_denied: "resource is on a deny list",
  resource_not_allowed: "resource is not on the allowlist",
  restricted_default_deny: "restricted tool with no explicit allow",
  no_policy_available: "restricted tool and no policies loaded",
  invalid_resource: "resource could not be checked safely",
  evaluation_error: "policies could not be evaluated",
  tool_allowed: "explicitly allowed",
  no_policy: "no policy applied",
};
