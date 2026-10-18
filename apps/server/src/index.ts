import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { openDb } from "@kiste/core/db";
import { createLocalBlobStore } from "@kiste/core/storage";
import { pino } from "pino";
import { createApp } from "./app.ts";
import { adminTokenHash } from "./auth.ts";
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
const admin = adminTokenHash(db, config.adminToken);
if (admin.generated) {
  logger.warn(
    { adminToken: admin.generated },
    "Admin-Token erzeugt. Es wird nur dieses eine Mal angezeigt; KISTE_ADMIN_TOKEN setzt ein eigenes.",
  );
}

const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));
const app = createApp({
  logger,
  db,
  blobs: createLocalBlobStore(join(config.dataDir, "blobs")),
  uploadDir: join(config.dataDir, "uploads"),
  adminTokenHash: admin.hash,
  webDir: existsSync(webDir) ? webDir : undefined,
});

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
