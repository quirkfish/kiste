import { serve } from "@hono/node-server";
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

const server = serve({ fetch: createApp(logger).fetch, port: config.port }, (info) => {
  logger.info(
    { port: info.port, publicUrl: config.publicUrl, dataDir: config.dataDir },
    "gestartet",
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
