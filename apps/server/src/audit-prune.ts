// Aufräumen des Audit-Logs (F-75, ADR 0018, #209): höchstens einmal je Stunde je Prozess, angestoßen nach einer
// API-Antwort, ohne eigenen Timer und ohne Job (ADR 0011). Ein Lauf löscht in kleinen Blöcken und lässt dazwischen den
// Event-Loop frei, denn `better-sqlite3` arbeitet synchron. Fehler werden gelogt und verschluckt (fail-open).
import { AUDIT_PRUNE_CHUNK, type Db, pruneAudit, recordAudit, trashedBefore } from "@kiste/core/db";
import type { BlobStore } from "@kiste/core/storage";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";
import { systemContext } from "./audit.ts";
import { purgeWithBlobs } from "./trash.ts";

/** Abstand zweier Läufe. */
export const AUDIT_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
/** Höchstens so viele Blöcke je Lauf (ADR 0018); der Rest folgt im nächsten Lauf. */
export const AUDIT_PRUNE_MAX_CHUNKS = 5;

export type AuditPruner = ReturnType<typeof createAuditPruner>;

/** Gibt den Event-Loop frei: Anfragen, die inzwischen warten, kommen vor dem nächsten Block dran. */
const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export function createAuditPruner(options: {
  db: Db;
  logger: Logger;
  /** Uhr (Tests); Standard ist die Systemzeit. */
  now?: () => Date;
  chunk?: number;
  maxChunks?: number;
  /** Papierkorb (ADR 0024): Assets, die länger als `days` Tage darin liegen, löscht derselbe Lauf; 0 heißt nie. */
  trash?: { blobs: BlobStore; days: number };
}) {
  const { db, logger } = options;
  const now = options.now ?? (() => new Date());
  const chunk = options.chunk ?? AUDIT_PRUNE_CHUNK;
  const maxChunks = options.maxChunks ?? AUDIT_PRUNE_MAX_CHUNKS;
  /** Beginn des letzten Laufs; anfangs keiner, also läuft der erste nach der ersten Antwort. */
  let lastStart: number | undefined;
  let running: Promise<PruneResult> | undefined;

  type PruneResult = { deleted: number; chunks: number };

  /** Ein Lauf: bis zu `maxChunks` Blöcke, früher Schluss bei einem unvollen Block, `audit.pruned` nur bei Löschungen. */
  async function run(): Promise<PruneResult> {
    const olderThan = now();
    let deleted = 0;
    let chunks = 0;
    try {
      while (chunks < maxChunks) {
        // Auch vor dem ersten Block: Die Antwort, nach der der Lauf startet, geht zuerst hinaus.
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
      logger.warn({ err, deleted, chunks }, "Aufräumen des Audit-Logs fehlgeschlagen");
    }
    if (options.trash && options.trash.days > 0) {
      const { blobs, days } = options.trash;
      try {
        const before = new Date(olderThan.getTime() - days * 24 * 60 * 60 * 1000);
        for (let i = 0; i < maxChunks; i++) {
          await yieldLoop();
          const ids = trashedBefore(db, before, chunk);
          // Ein Asset je Transaktion: eines mit vielen Versionen hält die Datenbank sonst lange.
          for (const id of ids) await purgeWithBlobs(db, blobs, id, "deadline", systemContext());
          if (ids.length < chunk) break;
        }
      } catch (err) {
        logger.warn({ err }, "Leeren des Papierkorbs fehlgeschlagen");
      }
    }
    return { deleted, chunks };
  }

  /**
   * Startet einen Lauf, wenn seit dem letzten eine Stunde vergangen ist und keiner läuft, ohne auf ihn zu warten. Der
   * Zeitstempel wird vor dem Lauf gesetzt, damit ein Fehler nicht jede Anfrage erneut anstößt. Liefert den gestarteten
   * Lauf (Tests), sonst `undefined`.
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
    /** Der laufende Lauf, sonst `undefined` (Tests warten darauf). */
    get running() {
      return running;
    },
  };
}

/** Die Middleware an der API: nach jeder Antwort, auch nach einem Fehler, `maybeRun`. */
export function auditPruneMiddleware(pruner: AuditPruner): MiddlewareHandler {
  return async (_c, next) => {
    try {
      await next();
    } finally {
      pruner.maybeRun();
    }
  };
}
