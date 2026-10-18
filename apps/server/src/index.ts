import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { openDb } from "@kiste/core/db";
import { pino } from "pino";
import { createApp } from "./app.ts";
import { type Config, loadConfig } from "./config.ts";

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const logger = pino({ level: config.logLevel });
const db = openDb(config.dataDir);

const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = createApp(logger, existsSync(webDir) ? webDir : undefined);

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info(
    { port: info.port, publicUrl: config.publicUrl, dataDir: config.dataDir },
    "gestartet",
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () =>
    server.close(() => {
      db.$client.close();
      process.exit(0);
    }),
  );
}
