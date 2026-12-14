export type LogLevel = "debug" | "info" | "warn" | "error";
type Fields = Record<string, unknown>;

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Field names whose values are always replaced, wherever they appear at the top level. */
const REDACTED_FIELDS = new Set([
  "authorization",
  "cookie",
  "password",
  "api_key",
  "apiKey",
  "token",
  "secret",
  "database_url",
  "DATABASE_URL",
]);

export interface Logger {
  debug(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

/**
 * Structured JSON logger. Callers must not pass request bodies; known secret
 * field names are redacted as a second line of defence.
 */
export function createLogger(
  minLevel: LogLevel,
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const log = (level: LogLevel, message: string, fields: Fields = {}) => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
    const safe: Fields = {};
    for (const [key, value] of Object.entries(fields)) {
      safe[key] = REDACTED_FIELDS.has(key) ? "[redacted]" : value;
    }
    write(JSON.stringify({ time: new Date().toISOString(), level, message, ...safe }));
  };
  return {
    debug: (message, fields) => log("debug", message, fields),
    info: (message, fields) => log("info", message, fields),
    warn: (message, fields) => log("warn", message, fields),
    error: (message, fields) => log("error", message, fields),
  };
}
