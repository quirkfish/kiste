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
  latestJobs,
  listRenditions,
  releaseRunningJobs,
} from "./db/index.ts";
import { applyAutoMetadata } from "./metadata.ts";
import type { BlobStore } from "./storage.ts";
import { canThumbnail, createThumbnails, thumbnailKinds } from "./thumbnails.ts";

export type JobHandler = (payload: Record<string, unknown>, job: Job) => Promise<void>;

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
  onError?: (job: Job, err: unknown) => void;
};

export function createWorker({
  db,
  handlers,
  concurrency = 1,
  pollMs = 1000,
  backoffMs = 5000,
  leaseMs = 10 * 60 * 1000,
  onError,
}: WorkerOptions) {
  let running = false;
  let loops: Promise<void>[] = [];

  /** Arbeitet einen fälligen Job ab; `false`, wenn keiner da war. */
  async function runOne(): Promise<boolean> {
    const job = claimJob(db, leaseMs);
    if (!job) return false;
    try {
      const handler = handlers[job.type];
      if (!handler) throw new Error(`Unbekannter Job-Typ „${job.type}“`);
      await handler(job.payload, job);
      finishJob(db, job.id);
    } catch (err) {
      onError?.(job, err);
      failJob(
        db,
        job,
        err instanceof Error ? err.message : String(err),
        backoffMs * 2 ** (job.attempts - 1),
      );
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

export function versionJobHandlers(db: Conn, blobs: BlobStore): Record<string, JobHandler> {
  return {
    [JOB_TYPES.metadata]: async ({ versionId }) => {
      await applyAutoMetadata(db, blobs, String(versionId));
    },
    [JOB_TYPES.thumbnail]: ({ versionId }) => createThumbnails(db, blobs, String(versionId)),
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

/** Erzeugte Renditions verwerfen und neu erzeugen lassen (F-85); mitgelieferte bleiben. */
export function regenerateRenditions(db: Conn, versionId: string) {
  deleteGeneratedRenditions(db, versionId);
  enqueueJob(db, { type: JOB_TYPES.thumbnail, ref: versionId, payload: { versionId } });
}

export type RenditionStatus = "none" | "pending" | "done" | "failed";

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
  return { status, error: job?.status === "failed" ? (job.error ?? undefined) : undefined, items };
}
