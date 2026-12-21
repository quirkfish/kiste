// Worker for the job queue in the server process (F-80) and the jobs around versions.
import {
  addUploadedRendition,
  assertMayEditJudged,
  type BlobReach,
  type Conn,
  claimJob,
  enqueueJob,
  failJob,
  finishJob,
  getVersionById,
  isAgent,
  JOB_TYPES,
  type Job,
  JobError,
  type JobFailure,
  latestJobs,
  listRenditions,
  type RenditionAttach,
  type RenditionOrigin,
  recordAudit,
  releaseRunningJobs,
  type VersionActor,
  versionTarget,
} from "./db/index.ts";
import {
  type AuditContext,
  DomainError,
  errorDetail,
  type Notice,
  type UploadWarningCode,
  uploadWarnings,
} from "./index.ts";
import { applyAutoMetadata } from "./metadata.ts";
import type { BlobStore } from "./storage.ts";
import {
  canThumbnail,
  createThumbnails,
  THUMBNAIL_TIME_LIMIT_MS,
  thumbnailKinds,
} from "./thumbnails.ts";

/**
 * A job handler. `signal` fires when the job exceeds its time limit: the worker then stops waiting, and the handler
 * should write nothing more afterwards.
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
  /** Jobs running at the same time (default 1, in line with N-2). */
  concurrency?: number;
  /** Wait time when there is nothing to do. */
  pollMs?: number;
  /** First wait time after an error; doubles with each attempt. */
  backoffMs?: number;
  /** How long a job counts as in progress before another run takes it over. */
  leaseMs?: number;
  /**
   * Time limit of a job (default 5 minutes), per type different in `timeLimits`. After it the job has failed for good
   * (`job_timeout`) and the worker moves on to the next one. Every limit must be shorter than `leaseMs`, otherwise
   * another run could take over a job that is still running.
   */
  timeLimitMs?: number;
  timeLimits?: Partial<Record<string, number>>;
  onError?: (job: Job, err: unknown) => void;
  /**
   * The queue itself failed (database locked, disk full). The worker waits with a growing back-off (from `backoffMs`,
   * at most `MAX_POLL_ERROR_WAIT_MS`) and keeps polling instead of ending the process.
   */
  onPollError?: (err: unknown) => void;
};

/** Upper bound of the wait after a failed poll; short so `stop()` does not hang long on a broken database. */
export const MAX_POLL_ERROR_WAIT_MS = 10_000;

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
  onPollError,
}: WorkerOptions) {
  for (const [type, limit] of Object.entries({ default: timeLimitMs, ...timeLimits })) {
    if (limit !== undefined && limit >= leaseMs) {
      throw new Error(
        `Time limit for ${type} (${limit} ms) must be shorter than leaseMs (${leaseMs} ms)`,
      );
    }
  }
  let running = false;
  let loops: Promise<void>[] = [];

  /**
   * Runs the handler for at most `limit` ms. A handler cannot be aborted (sharp computes in its own thread); after the
   * limit the worker stops waiting and fires `signal` so the handler writes nothing more.
   */
  async function runLimited(handler: JobHandler, job: Job, limit: number) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new JobError("job_timeout", `Time limit of ${limit} ms exceeded`, {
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

  /** Processes one due job; `false` if there was none. */
  async function runOne(): Promise<boolean> {
    const job = claimJob(db, leaseMs);
    if (!job) return false;
    try {
      const handler = handlers[job.type];
      if (!handler) {
        throw new JobError("unknown_job_type", `Unknown job type "${job.type}"`, {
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

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  async function loop() {
    let failures = 0;
    while (running) {
      // An unhandled rejection here would end the server process (S-21): a database error only degrades the worker.
      try {
        const worked = await runOne();
        failures = 0;
        if (!worked) await sleep(pollMs);
      } catch (err) {
        onPollError?.(err);
        await sleep(Math.min(backoffMs * 2 ** failures, MAX_POLL_ERROR_WAIT_MS));
        failures++;
      }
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
    /** Process everything due right away (for tests and tools). */
    async drain() {
      while (await runOne()) {}
    },
  };
}

export { JOB_TYPES };

/**
 * Time limits of the jobs around versions for `createWorker`. `applyAutoMetadata` limits metadata itself (a time
 * limit there is a warning, not an error); only the worker's general limit applies to it.
 */
export const VERSION_JOB_TIME_LIMITS = { [JOB_TYPES.thumbnail]: THUMBNAIL_TIME_LIMIT_MS };

export function versionJobHandlers(db: Conn, blobs: BlobStore): Record<string, JobHandler> {
  return {
    [JOB_TYPES.metadata]: async ({ versionId }, _job, signal) => {
      await applyAutoMetadata(db, blobs, String(versionId), signal);
    },
    [JOB_TYPES.thumbnail]: ({ versionId, regenerate }, _job, signal) =>
      createThumbnails(db, blobs, String(versionId), signal, { regenerate: regenerate === true }),
  };
}

/** After a version is created: extract metadata, create missing thumbnails. */
export function enqueueVersionJobs(db: Conn, versionId: string) {
  enqueueJob(db, { type: JOB_TYPES.metadata, ref: versionId, payload: { versionId } });
  const main = getVersionById(db, versionId).files.find((f) => f.role === "main");
  const existing = new Set(listRenditions(db, versionId).map((r) => r.kind));
  if (main && canThumbnail(main.mime) && thumbnailKinds.some((k) => !existing.has(k))) {
    enqueueJob(db, { type: JOB_TYPES.thumbnail, ref: versionId, payload: { versionId } });
  }
}

/**
 * Has the generated renditions made again (F-85), in one transaction; supplied ones stay. The generated rows stay until
 * the job replaces them in place (#23): between the request and the job there is no gap a supplied rendition could
 * fill. Besides the thumbnails it queues the metadata job: it catches up on what was missing at the first extraction
 * (e.g. triangles and dimensions from `preview-glb`). What is already in `metadata.auto` stays, as with every
 * extraction (`setAutoMetadata`). `audit`: `version.renditions_regenerated`. `actor`: neither an agent nor a human's token without
 * `verdict` touches the renditions of a judged version (`assertMayEditJudged`, #23).
 */
export function regenerateRenditions(
  db: Conn,
  versionId: string,
  audit?: AuditContext,
  actor?: VersionActor,
) {
  db.transaction((tx) => {
    assertMayEditJudged(tx, actor, getVersionById(tx, versionId));
    enqueueJob(tx, {
      type: JOB_TYPES.thumbnail,
      ref: versionId,
      payload: { versionId, regenerate: true },
    });
    enqueueJob(tx, { type: JOB_TYPES.metadata, ref: versionId, payload: { versionId } });
    recordAudit(tx, audit, () => {
      const { assetId, number } = getVersionById(tx, versionId);
      return {
        action: "version.renditions_regenerated",
        ...versionTarget(tx, assetId, number),
        details: { number },
      };
    });
  });
}

/**
 * Attaches a rendition to an existing version (ADR 0022, `addUploadedRendition`), in one transaction with its audit row
 * `version.rendition_added` (#23). A kind the server generates for this version (`thumb-256`, `thumb-1024` of an image
 * it can read) is refused with `conflict` (`rendition_generated`): a supplied file never takes the place of a generated
 * thumbnail, so what a human approved keeps looking as it did. For audio, video and other main files the server makes no
 * thumbnails, and a supplied `thumb-256` stays the way to give them one.
 *
 * `origin` `viewer` (ADR 0034): a still the web UI's 3D viewer rendered, only for `thumb-256` and `thumb-1024`. A
 * supplied rendition replaces a viewer-made one; `replace` (a human's "Use this view as thumbnail", never an agent's)
 * lets a viewer still replace a supplied one. Returns what happened (`kept`: nothing changed, no audit row). `actor`:
 * neither an agent nor a human's token without `verdict` adds renditions to a judged version (`assertMayEditJudged`,
 * #23); `blobReach`: only a blob it may read (#34), otherwise "Unknown blobs".
 */
export function addSuppliedRendition(
  db: Conn,
  versionId: string,
  rendition: {
    kind: string;
    sha256: string;
    mime?: string | null;
    origin?: RenditionOrigin;
    replace?: boolean;
  },
  audit?: AuditContext,
  actor?: VersionActor & { blobReach?: BlobReach },
): RenditionAttach {
  return db.transaction((tx) => {
    const version = getVersionById(tx, versionId);
    assertMayEditJudged(tx, actor, version);
    const origin = rendition.origin ?? "uploaded";
    if (origin === "viewer" && !thumbnailKinds.includes(rendition.kind)) {
      throw new DomainError(
        "invalid",
        `The 3D viewer only makes thumbnails (${thumbnailKinds.join(", ")}), not "${rendition.kind}"`,
      );
    }
    if (rendition.replace && origin !== "viewer") {
      throw new DomainError("invalid", 'Only a rendition with origin "viewer" takes replace');
    }
    if (rendition.replace && isAgent(tx, actor?.userId)) {
      throw new DomainError(
        "forbidden",
        "Only a human replaces a supplied thumbnail with a view from the 3D viewer",
        "human_only",
      );
    }
    const main = version.files.find((f) => f.role === "main");
    if (thumbnailKinds.includes(rendition.kind) && main && canThumbnail(main.mime)) {
      throw new DomainError(
        "conflict",
        `The server generates "${rendition.kind}" for this version; a supplied file cannot take its place`,
        "rendition_generated",
      );
    }
    const result = addUploadedRendition(
      tx,
      versionId,
      rendition.kind,
      rendition.sha256,
      rendition.mime,
      actor?.blobReach,
      { origin, replace: rendition.replace },
    );
    if (result !== "kept") {
      recordAudit(tx, audit, () => {
        const stored = listRenditions(tx, versionId).find((r) => r.kind === rendition.kind);
        return {
          action: "version.rendition_added",
          ...versionTarget(tx, version.assetId, version.number),
          details: {
            number: version.number,
            kind: rendition.kind,
            sha256: rendition.sha256,
            mime: stored?.mime ?? "",
            ...(origin === "viewer" ? { origin } : {}),
            ...(result === "replaced" ? { replaced: true } : {}),
          },
        };
      });
    }
    return result;
  });
}

/**
 * The upload hints (`uploadWarnings`) for a version just created, from its main file and its renditions; `undefined`
 * when there are none, so the response leaves `warnings` out.
 */
export function createdVersionWarnings(
  db: Conn,
  version: { id: string; files: { role: string; mime: string; path: string }[] },
): Notice<UploadWarningCode>[] | undefined {
  const main = version.files.find((f) => f.role === "main");
  if (!main) return undefined;
  const warnings = uploadWarnings(
    main,
    listRenditions(db, version.id).map((r) => r.kind),
  );
  return warnings.length > 0 ? warnings : undefined;
}

export type RenditionStatus = "none" | "pending" | "done" | "failed";

/**
 * Error of a failed job for display: code with parameters (ADR 0011); for rows from before the codes, the stored
 * message (German).
 */
export const jobErrorOf = (job: Job): Notice | string | undefined =>
  job.errorCode
    ? { code: job.errorCode, ...(job.errorParams ? { params: job.errorParams } : {}) }
    : (job.error ?? undefined);

/** Renditions of a version and the state of their generation. */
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
