// Upload queue: limits concurrent uploads, keeps track of state and progress, and knows neither the network nor React.
// What a single upload does is defined by the `run` the caller passes in.
import { newIdempotencyKey } from "@quirkfish/kiste-api";

/** Where a file should go: as a new asset into a project or as a new version of an asset. */
export type UploadTarget =
  | { kind: "asset"; project: string }
  | {
      kind: "version";
      asset: { id: string; name: string; slug: string; projectSlug: string };
      note?: string;
    };

/** The asset the upload led to, and the number of the version created. */
export type UploadResult = { assetId: string; projectSlug: string; slug: string; version: number };

export type UploadStatus = "queued" | "uploading" | "done" | "error";

export type Upload = {
  id: number;
  /**
   * Identifier of the operation for the server (`Idempotency-Key`, ADR 0011): stays the same across retries so an attempt
   * after a lost response does not create a second asset.
   */
  key: string;
  file: File;
  target: UploadTarget;
  status: UploadStatus;
  /** Bytes the server has confirmed. */
  sent: number;
  error?: Error;
  /** Set once the upload is complete. */
  result?: UploadResult;
};

export type UploadHooks = {
  /** Fired on abort; the `run` should then end with the signal's reason. */
  signal: AbortSignal;
  onProgress: (sent: number) => void;
};

export type UploadRunner = (upload: Upload, hooks: UploadHooks) => Promise<UploadResult>;

/** Concurrent uploads: enough for full pipes, few enough for the server (N-2). */
export const MAX_PARALLEL_UPLOADS = 3;

const sameTarget = (a: UploadTarget, b: UploadTarget) =>
  a.kind === "asset"
    ? b.kind === "asset" && a.project === b.project
    : b.kind === "version" && a.asset.id === b.asset.id;

/** The same file (name, size, modification time) for the same target: chosen or dropped twice, it is one upload. */
const isSame = (upload: Upload, file: File, target: UploadTarget) =>
  upload.file.name === file.name &&
  upload.file.size === file.size &&
  upload.file.lastModified === file.lastModified &&
  sameTarget(upload.target, target);

/** Is anything still running or waiting? */
export const isActive = (uploads: readonly Upload[]) =>
  uploads.some((upload) => upload.status === "queued" || upload.status === "uploading");

export function createUploadQueue(options: {
  run: UploadRunner;
  concurrency?: number;
  /** After every successful upload. */
  onDone?: (upload: Upload & { result: UploadResult }) => void;
  /**
   * Discards the stored state of an aborted upload, or of one removed from the list, that was not complete (on the
   * server and locally). For a running one only once its run has ended.
   */
  onDiscard?: (upload: Upload) => Promise<void> | void;
}) {
  const { run, concurrency = MAX_PARALLEL_UPLOADS, onDone, onDiscard } = options;
  let uploads: readonly Upload[] = [];
  let nextId = 1;
  const controllers = new Map<number, AbortController>();
  /** Per running upload: resolved once its run has ended. */
  const runs = new Map<number, Promise<void>>();
  const listeners = new Set<() => void>();

  function set(next: readonly Upload[]) {
    uploads = next;
    for (const listener of [...listeners]) listener();
  }

  /** Changes an upload while it is still in the list (an aborted one reports nothing anymore). */
  function patch(id: number, fields: Partial<Upload>) {
    if (!uploads.some((upload) => upload.id === id)) return;
    set(uploads.map((upload) => (upload.id === id ? { ...upload, ...fields } : upload)));
  }

  /** Starts waiting uploads until `concurrency` are running. */
  function pump() {
    let free = concurrency - uploads.filter((upload) => upload.status === "uploading").length;
    for (const upload of uploads) {
      if (free <= 0) return;
      if (upload.status === "queued") {
        free--;
        void start(upload);
      }
    }
  }

  async function start(upload: Upload) {
    const controller = new AbortController();
    controllers.set(upload.id, controller);
    let ended = () => {};
    runs.set(
      upload.id,
      new Promise<void>((resolve) => {
        ended = resolve;
      }),
    );
    patch(upload.id, { status: "uploading", sent: 0, error: undefined });
    let finished: (Upload & { result: UploadResult }) | undefined;
    try {
      const result = await run(
        { ...upload, status: "uploading", sent: 0 },
        { signal: controller.signal, onProgress: (sent) => patch(upload.id, { sent }) },
      );
      // Aborted: `cancel` has already removed the upload from the list, its outcome no longer counts.
      if (!controller.signal.aborted) {
        patch(upload.id, { status: "done", sent: upload.file.size, result });
        finished = { ...upload, status: "done", sent: upload.file.size, result };
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        patch(upload.id, {
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        });
      }
    } finally {
      controllers.delete(upload.id);
      runs.delete(upload.id);
      ended();
    }
    pump();
    if (finished) onDone?.(finished);
  }

  /** Discards the state of an upload that leaves the list without being complete; errors in doing so do not count. */
  async function discard(upload: Upload) {
    if (!onDiscard || upload.status === "done") return;
    await runs.get(upload.id);
    try {
      await onDiscard(upload);
    } catch {
      // If the state stays on the server, the server cleans it up after 7 days.
    }
  }

  function retry(id: number) {
    if (uploads.find((upload) => upload.id === id)?.status !== "error") return;
    patch(id, { status: "queued", error: undefined });
    pump();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => uploads,

    /**
     * Adds every file as an upload of its own. If the same file for the same target is already in the list and not
     * complete, it is not added again: a failed upload is retried instead.
     */
    add(files: File[], target: UploadTarget) {
      const added: Upload[] = [];
      const failed: number[] = [];
      for (const file of files) {
        const same = [...uploads, ...added].find(
          (upload) => upload.status !== "done" && isSame(upload, file, target),
        );
        if (!same) {
          added.push({
            id: nextId++,
            key: newIdempotencyKey(),
            file,
            target,
            status: "queued",
            sent: 0,
          });
        } else if (same.status === "error") failed.push(same.id);
      }
      set([...uploads, ...added]);
      for (const id of failed) retry(id);
      pump();
    },

    /**
     * Aborts a running upload or removes a waiting, complete or failed one from the list. Resolves once its state is
     * discarded (`onDiscard`).
     */
    cancel(id: number): Promise<void> {
      const upload = uploads.find((candidate) => candidate.id === id);
      controllers.get(id)?.abort();
      set(uploads.filter((candidate) => candidate.id !== id));
      pump();
      return upload ? discard(upload) : Promise.resolve();
    },

    /** Retries a failed upload. */
    retry,

    /** Retries all failed uploads whose error is `resumable` (e.g. back online). */
    retryFailed(resumable: (error: Error) => boolean) {
      for (const upload of uploads) {
        if (upload.status === "error" && upload.error && resumable(upload.error)) {
          retry(upload.id);
        }
      }
    },

    /** Removes the completed uploads from the list. */
    clearFinished() {
      set(uploads.filter((upload) => upload.status !== "done"));
    },

    /** Aborts everything and clears the list. Resolves once the state of all uploads is discarded (`onDiscard`). */
    async cancelAll(): Promise<void> {
      const removed = uploads;
      for (const controller of controllers.values()) controller.abort();
      set([]);
      await Promise.all(removed.map(discard));
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
