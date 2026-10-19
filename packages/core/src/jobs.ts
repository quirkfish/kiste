// Worker für die Job-Queue im Server-Prozess (F-80) und die Jobs rund um Versionen.
import {
  type Conn,
  claimJob,
  deleteGeneratedRenditions,
  enqueueJob,
  failJob,
  finishJob,
  getVersionById,
  type Job,
  JobError,
  type JobFailure,
  latestJobs,
  listRenditions,
  releaseRunningJobs,
} from "./db/index.ts";
import { errorDetail, type Notice } from "./index.ts";
import { applyAutoMetadata } from "./metadata.ts";
import type { BlobStore } from "./storage.ts";
import {
  canThumbnail,
  createThumbnails,
  THUMBNAIL_TIME_LIMIT_MS,
  thumbnailKinds,
} from "./thumbnails.ts";

/**
 * Ein Job-Handler. `signal` wird ausgelöst, wenn der Job sein Zeitlimit überschreitet: Der Worker wartet dann nicht
 * länger, der Handler soll danach nichts mehr schreiben.
 */
export type JobHandler = (
  payload: Record<string, unknown>,
  job: Job,
  signal: AbortSignal,
) => Promise<void>;

function failureOf(err: unknown): JobFailure {
  if (err instanceof JobError) {
    return { code: err.code, params: err.params, message: err.message, final: err.final };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { code: "job_failed", params: { detail: errorDetail(err) }, message };
}

export type WorkerOptions = {
  db: Conn;
  handlers: Record<string, JobHandler>;
  /** Gleichzeitig laufende Jobs (Standard 1, passend zu N-2). */
  concurrency?: number;
  /** Wartezeit, wenn nichts zu tun ist. */
  pollMs?: number;
  /** Erste Wartezeit nach einem Fehler; verdoppelt sich pro Versuch. */
  backoffMs?: number;
  /** So lange gilt ein Job als in Arbeit, bevor ihn ein anderer Durchlauf übernimmt. */
  leaseMs?: number;
  /**
   * Zeitlimit eines Jobs (Standard 5 Minuten), je Typ abweichend in `timeLimits`. Danach ist er endgültig gescheitert
   * (`job_timeout`) und der Worker macht mit dem nächsten weiter. Jedes Limit muss kürzer sein als `leaseMs`, sonst
   * könnte ein anderer Durchlauf einen Job übernehmen, der noch läuft.
   */
  timeLimitMs?: number;
  timeLimits?: Partial<Record<string, number>>;
  onError?: (job: Job, err: unknown) => void;
};

export function createWorker({
  db,
  handlers,
  concurrency = 1,
  pollMs = 1000,
  backoffMs = 5000,
  leaseMs = 10 * 60 * 1000,
  timeLimitMs = 5 * 60 * 1000,
  timeLimits = {},
  onError,
}: WorkerOptions) {
  for (const [type, limit] of Object.entries({ default: timeLimitMs, ...timeLimits })) {
    if (limit !== undefined && limit >= leaseMs) {
      throw new Error(
        `Zeitlimit für ${type} (${limit} ms) muss kürzer sein als leaseMs (${leaseMs} ms)`,
      );
    }
  }
  let running = false;
  let loops: Promise<void>[] = [];

  /**
   * Führt den Handler aus, höchstens `limit` ms lang. Ein Handler lässt sich nicht abbrechen (sharp rechnet in einem
   * eigenen Thread); nach dem Limit wartet der Worker nicht länger und löst `signal` aus, damit er nichts mehr schreibt.
   */
  async function runLimited(handler: JobHandler, job: Job, limit: number) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new JobError("job_timeout", `Zeitlimit von ${limit} ms überschritten`, {
          params: { seconds: Math.ceil(limit / 1000) },
          final: true,
        });
        controller.abort(err);
        reject(err);
      }, limit);
    });
    try {
      await Promise.race([handler(job.payload, job, controller.signal), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Arbeitet einen fälligen Job ab; `false`, wenn keiner da war. */
  async function runOne(): Promise<boolean> {
    const job = claimJob(db, leaseMs);
    if (!job) return false;
    try {
      const handler = handlers[job.type];
      if (!handler) {
        throw new JobError("unknown_job_type", `Unbekannter Job-Typ „${job.type}“`, {
          params: { type: job.type },
          final: true,
        });
      }
      await runLimited(handler, job, timeLimits[job.type] ?? timeLimitMs);
      finishJob(db, job.id);
    } catch (err) {
      onError?.(job, err);
      failJob(db, job, failureOf(err), backoffMs * 2 ** (job.attempts - 1));
    }
    return true;
  }

  async function loop() {
    while (running) {
      if (!(await runOne())) await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  return {
    start() {
      releaseRunningJobs(db);
      running = true;
      loops = Array.from({ length: concurrency }, loop);
    },
    async stop() {
      running = false;
      await Promise.all(loops);
    },
    /** Alles Fällige sofort abarbeiten (für Tests und Werkzeuge). */
    async drain() {
      while (await runOne()) {}
    },
  };
}

export const JOB_TYPES = { metadata: "metadata.extract", thumbnail: "thumbnail.image" } as const;

/**
 * Zeitlimits der Jobs rund um Versionen für `createWorker`. Metadaten begrenzt `applyAutoMetadata` selbst (ein
 * Zeitlimit dort ist ein Hinweis, kein Fehler); für sie gilt nur das allgemeine Limit des Workers.
 */
export const VERSION_JOB_TIME_LIMITS = { [JOB_TYPES.thumbnail]: THUMBNAIL_TIME_LIMIT_MS };

export function versionJobHandlers(db: Conn, blobs: BlobStore): Record<string, JobHandler> {
  return {
    [JOB_TYPES.metadata]: async ({ versionId }, _job, signal) => {
      await applyAutoMetadata(db, blobs, String(versionId), signal);
    },
    [JOB_TYPES.thumbnail]: ({ versionId }, _job, signal) =>
      createThumbnails(db, blobs, String(versionId), signal),
  };
}

/** Nach dem Anlegen einer Version: Metadaten auslesen, fehlende Thumbnails erzeugen. */
export function enqueueVersionJobs(db: Conn, versionId: string) {
  enqueueJob(db, { type: JOB_TYPES.metadata, ref: versionId, payload: { versionId } });
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  const existing = new Set(listRenditions(db, versionId).map((r) => r.kind));
  if (main && canThumbnail(main.mime) && thumbnailKinds.some((k) => !existing.has(k))) {
    enqueueJob(db, { type: JOB_TYPES.thumbnail, ref: versionId, payload: { versionId } });
  }
}

/**
 * Erzeugte Renditions verwerfen und neu erzeugen lassen (F-85), in einer Transaktion; mitgelieferte bleiben. Neben den
 * Thumbnails reiht sie den Metadaten-Job ein: Er holt nach, was beim ersten Auslesen fehlte (z. B. Dreiecke und Maße aus
 * `preview-glb`). Was schon in `metadata.auto` steht, bleibt, wie bei jedem Auslesen (`setAutoMetadata`).
 */
export function regenerateRenditions(db: Conn, versionId: string) {
  db.transaction((tx) => {
    deleteGeneratedRenditions(tx, versionId);
    enqueueJob(tx, { type: JOB_TYPES.thumbnail, ref: versionId, payload: { versionId } });
    enqueueJob(tx, { type: JOB_TYPES.metadata, ref: versionId, payload: { versionId } });
  });
}

export type RenditionStatus = "none" | "pending" | "done" | "failed";

/**
 * Fehler eines gescheiterten Jobs für die Anzeige: Code mit Parametern (ADR 0011), bei Zeilen von vor den Codes die
 * gespeicherte Meldung (Deutsch).
 */
export const jobErrorOf = (job: Job): Notice | string | undefined =>
  job.errorCode
    ? { code: job.errorCode, ...(job.errorParams ? { params: job.errorParams } : {}) }
    : (job.error ?? undefined);

/** Renditions einer Version und der Stand ihrer Erzeugung. */
export function renditionStatus(db: Conn, versionId: string) {
  const items = listRenditions(db, versionId);
  const [job] = latestJobs(db, versionId, [JOB_TYPES.thumbnail]);
  const status: RenditionStatus = !job
    ? items.length > 0
      ? "done"
      : "none"
    : job.status === "running"
      ? "pending"
      : job.status;
  return { status, error: job?.status === "failed" ? jobErrorOf(job) : undefined, items };
}
