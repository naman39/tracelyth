import pkg from "../package.json" with { type: "json" };
import { createApp } from "./app";
import { loadConfig } from "./config";
import { createDatabase } from "./db/client";
import { runMigrations } from "./db/migrate";
import { createLogger } from "./lib/logger";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);

if (config.MIGRATE_ON_START) {
  await runMigrations(config.DATABASE_URL);
  logger.info("migrations applied");
}

const database = createDatabase(config.DATABASE_URL);
const app = createApp({
  config,
  db: database.db,
  logger,
  version: pkg.version,
  checkDatabase: database.ping,
});

const server = Bun.serve({ port: config.PORT, fetch: app.fetch });
logger.info("server listening", { port: server.port, env: config.NODE_ENV });

async function shutdown(signal: string) {
  logger.info("shutting down", { signal });
  await server.stop();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
