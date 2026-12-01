// Cleanup of the audit log (F-75, ADR 0018): at most once an hour per process, triggered after an API response,
// without its own timer and without a job (ADR 0011). A run deletes in small chunks and frees the event loop in
// between, because `better-sqlite3` works synchronously. Errors are logged and swallowed (fail-open).
import { AUDIT_PRUNE_CHUNK, type Db, pruneAudit, recordAudit, trashedBefore } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";
import { systemContext } from "./audit.ts";
import { purgeWithBlobs } from "./trash.ts";

/** Interval between two runs. */
export const AUDIT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
/** At most this many chunks per run (ADR 0018); the rest follows in the next run. */
export const AUDIT_PRUNE_MAX_CHUNKS = 5;

export type AuditPruner = ReturnType<typeof createAuditPruner>;

/** Frees the event loop: requests that are waiting by now get their turn before the next chunk. */
const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export function createAuditPruner(options: {
  db: Db;
  logger: Logger;
  /** Clock (tests); the default is the system time. */
  now?: () => Date;
  chunk?: number;
  maxChunks?: number;
  /** Trash (ADR 0024): the same run deletes assets that have been in it longer than `days` days; 0 means never. */
  trash?: { blobs: BlobStore; days: number };
}) {
  const { db, logger } = options;
  const now = options.now ?? (() => new Date());
  const chunk = options.chunk ?? AUDIT_PRUNE_CHUNK;
  const maxChunks = options.maxChunks ?? AUDIT_PRUNE_MAX_CHUNKS;
  /** Start of the last run; initially none, so the first one runs after the first response. */
  let lastStart: number | undefined;
  let running: Promise<PruneResult> | undefined;

  type PruneResult = { deleted: number; chunks: number };

  /** One run: up to `maxChunks` chunks, early end on a chunk that is not full, `audit.pruned` only with deletions. */
  async function run(): Promise<PruneResult> {
    const olderThan = now();
    let deleted = 0;
    let chunks = 0;
    try {
      while (chunks < maxChunks) {
        // Before the first chunk too: the response after which the run starts goes out first.
        await yieldLoop();
        const block = pruneAudit(db, olderThan, chunk);
        chunks++;
        deleted += block.deleted;
        if (block.deleted < chunk) break;
      }
      if (deleted > 0) {
        recordAudit(db, systemContext(), () => ({
          action: "audit.pruned",
          projectId: null,
          target: null,
          details: { deleted, olderThan: olderThan.toISOString() },
        }));
      }
    } catch (err) {
      logger.warn({ err, deleted, chunks }, "cleaning up the audit log failed");
    }
    if (options.trash && options.trash.days > 0) {
      const { blobs, days } = options.trash;
      try {
        const before = new Date(olderThan.getTime() - days * 24 * 60 * 60 * 1000);
        for (let i = 0; i < maxChunks; i++) {
          await yieldLoop();
          const ids = trashedBefore(db, before, chunk);
          // One asset per transaction: one with many versions would otherwise hold the database for a long time.
          for (const id of ids) await purgeWithBlobs(db, blobs, id, "deadline", systemContext());
          if (ids.length < chunk) break;
        }
      } catch (err) {
        logger.warn({ err }, "emptying the trash failed");
      }
    }
    return { deleted, chunks };
  }

  /**
   * Starts a run if an hour has passed since the last one and none is running, without waiting for it. The timestamp
   * is set before the run so an error does not trigger it again on every request. Returns the started run (tests),
   * otherwise `undefined`.
   */
  function maybeRun(): Promise<PruneResult> | undefined {
    if (running) return undefined;
    const at = now().getTime();
    if (lastStart !== undefined && at - lastStart < AUDIT_PRUNE_INTERVAL_MS) return undefined;
    lastStart = at;
    const started = run().finally(() => {
      running = undefined;
    });
    running = started;
    return started;
  }

  return {
    run,
    maybeRun,
    /** The running run, otherwise `undefined` (tests wait for it). */
    get running() {
      return running;
    },
  };
}

/** The middleware on the API: after every response, also after an error, `maybeRun`. */
export function auditPruneMiddleware(pruner: AuditPruner): MiddlewareHandler {
  return async (_c, next) => {
    try {
      await next();
    } finally {
      pruner.maybeRun();
    }
  };
}
