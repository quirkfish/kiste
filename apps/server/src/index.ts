import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { openDb, setupCode } from "@kiste/core/db";
import { createWorker, VERSION_JOB_TIME_LIMITS, versionJobHandlers } from "@kiste/core/jobs";
import { createLocalBlobStore } from "@kiste/core/storage";
import { pino } from "pino";
import { createApp } from "./app.ts";
import { adminTokenHash } from "./auth.ts";
import { type Config, configWarnings, loadConfig } from "./config.ts";
import { presignSecret } from "./presign.ts";

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const logger = pino({ level: config.logLevel });
const db = openDb(config.dataDir);
for (const warning of configWarnings(config)) logger.warn(warning);
const admin = adminTokenHash(db, config.adminToken);
if (admin.dropped) {
  logger.warn(
    "KISTE_ADMIN_TOKEN is set: the admin token generated on first start is no longer valid and was deleted.",
  );
}
// Whoever has set an admin token can set Kiste up with it; then the log carries no secret.
const code = config.adminToken ? undefined : setupCode(db);
if (code) {
  logger.warn(
    { setupCode: code },
    "Kiste is not set up yet: open it in the browser and enter this setup code. `node src/setup.ts` in the container shows it again.",
  );
}

const presign = presignSecret(config.dataDir, db);
if (presign.replacedLegacy) {
  logger.warn(
    "Presign key moved out of the database: a new key is in presign.key, presigned URLs issued before this start are invalid.",
  );
}

const webDir = fileURLToPath(new URL("../../web/dist", import.meta.url));
// The built CLI (`pnpm build`). In the image it sits at the same place relative to the server: the path is coupled to
// `COPY … kiste.mjs` in the Dockerfile (and to the step `kiste.mjs --version` in the `docker` job).
const cliBundle = fileURLToPath(new URL("../../../packages/cli/dist/kiste.mjs", import.meta.url));
const blobs = createLocalBlobStore(join(config.dataDir, "blobs"));
const worker = createWorker({
  db,
  handlers: versionJobHandlers(db, blobs),
  timeLimits: VERSION_JOB_TIME_LIMITS,
  concurrency: config.jobConcurrency,
  onError: (job, err) =>
    logger.warn({ err, job: { id: job.id, type: job.type, attempts: job.attempts } }, "job failed"),
  onPollError: (err) => logger.error({ err }, "job queue unavailable, retrying"),
});
worker.start();

const app = createApp({
  logger,
  db,
  blobs,
  uploadDir: join(config.dataDir, "uploads"),
  adminTokenHash: admin.hash,
  presignSecret: presign.secret,
  publicUrl: config.publicUrl,
  maxUploadBytes: config.maxUploadBytes,
  auditRetention: config.auditRetention,
  trashDays: config.trashDays,
  webDir: existsSync(webDir) ? webDir : undefined,
  cliBundle,
});

// The E2E fixture (`apps/web/e2e/fixtures.ts`) recognizes from `port` and `dataDir` in this line that its server is listening.
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  logger.info({ port: info.port, publicUrl: config.publicUrl, dataDir: config.dataDir }, "started");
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
