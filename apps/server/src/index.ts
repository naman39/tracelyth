import pkg from "../package.json" with { type: "json" };
import { createApp } from "./app";
import { analysisProvider, loadConfig } from "./config";
import { createDatabase } from "./db/client";
import { runMigrations } from "./db/migrate";
import { createClaudeModel } from "./domain/analysis/model";
import { createAnalysisService } from "./domain/analysis/service";
import { createLogger } from "./lib/logger";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);

if (config.MIGRATE_ON_START) {
  await runMigrations(config.DATABASE_URL);
  logger.info("migrations applied");
}

const database = createDatabase(config.DATABASE_URL);
// With ANALYSIS_PROVIDER=anthropic and no key, the SDK falls back to an `ant auth login` profile.
const analysis = createAnalysisService({
  db: database.db,
  logger,
  model:
    analysisProvider(config) === "anthropic"
      ? createClaudeModel({ model: config.ANALYSIS_MODEL, apiKey: config.ANTHROPIC_API_KEY })
      : null,
});
logger.info("AI write-ups", {
  provider: analysisProvider(config),
  model: analysis.available ? config.ANALYSIS_MODEL : null,
});

const app = createApp({
  config,
  db: database.db,
  logger,
  version: pkg.version,
  checkDatabase: database.ping,
  analysis,
});

const server = Bun.serve({ port: config.PORT, fetch: app.fetch });
logger.info("server listening", { port: server.port, env: config.NODE_ENV });

async function shutdown(signal: string) {
  logger.info("shutting down", { signal });
  await server.stop();
  // Give running write-ups a moment; any left pending are marked stale on their next request.
  await Promise.race([analysis.idle(), Bun.sleep(5_000)]);
  await database.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
