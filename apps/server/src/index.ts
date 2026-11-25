import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { openDb } from "@kiste/core/db";
import { createWorker, VERSION_JOB_TIME_LIMITS, versionJobHandlers } from "@kiste/core/jobs";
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
// Die gebaute CLI (`pnpm build`). Im Image liegt sie an derselben Stelle relativ zum Server: Der Pfad ist mit dem
// `COPY … kiste.mjs` im Dockerfile gekoppelt (und mit dem Schritt `kiste.mjs --version` im Job `docker`).
const cliBundle = fileURLToPath(new URL("../../../packages/cli/dist/kiste.mjs", import.meta.url));
const blobs = createLocalBlobStore(join(config.dataDir, "blobs"));
const worker = createWorker({
  db,
  handlers: versionJobHandlers(db, blobs),
  timeLimits: VERSION_JOB_TIME_LIMITS,
  concurrency: config.jobConcurrency,
  onError: (job, err) =>
    logger.warn(
      { err, job: { id: job.id, type: job.type, attempts: job.attempts } },
      "Job fehlgeschlagen",
    ),
});
worker.start();

const app = createApp({
  logger,
  db,
  blobs,
  uploadDir: join(config.dataDir, "uploads"),
  adminTokenHash: admin.hash,
  publicUrl: config.publicUrl,
  maxUploadBytes: config.maxUploadBytes,
  auditRetention: config.auditRetention,
  trashDays: config.trashDays,
  webDir: existsSync(webDir) ? webDir : undefined,
  cliBundle,
});

// Die E2E-Fixture (`apps/web/e2e/fixtures.ts`) erkennt an `port` und `dataDir` dieser Zeile, dass ihr Server lauscht.
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info(
    { port: info.port, publicUrl: config.publicUrl, dataDir: config.dataDir },
    "gestartet",
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () =>
    server.close(async () => {
      await worker.stop();
      db.$client.close();
      process.exit(0);
    }),
  );
}
