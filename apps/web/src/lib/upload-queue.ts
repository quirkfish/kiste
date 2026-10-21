// Warteschlange für Uploads: begrenzt die gleichzeitigen, führt Buch über Stand und Fortschritt und kennt
// weder das Netz noch React. Was ein einzelner Upload tut, bestimmt der `run`, den der Aufrufer mitgibt.
import { newIdempotencyKey } from "@kiste/api";

/** Wohin eine Datei soll: als neues Asset in ein Projekt oder als neue Version eines Assets. */
export type UploadTarget =
  | { kind: "asset"; project: string }
  | {
      kind: "version";
      asset: { id: string; name: string; slug: string; projectSlug: string };
      note?: string;
    };

/** Das Asset, zu dem der Upload geführt hat, und die Nummer der angelegten Version. */
export type UploadResult = { assetId: string; projectSlug: string; slug: string; version: number };

export type UploadStatus = "queued" | "uploading" | "done" | "error";

export type Upload = {
  id: number;
  /**
   * Kennung des Vorgangs für den Server (`Idempotency-Key`, ADR 0011): bleibt über Wiederholungen gleich, damit ein
   * Versuch nach verlorener Antwort kein zweites Asset anlegt.
   */
  key: string;
  file: File;
  target: UploadTarget;
  status: UploadStatus;
  /** Bytes, die der Server bestätigt hat. */
  sent: number;
  error?: Error;
  /** Gesetzt, sobald der Upload fertig ist. */
  result?: UploadResult;
};

export type UploadHooks = {
  /** Wird bei Abbruch ausgelöst; der `run` soll dann mit dem Grund des Signals enden. */
  signal: AbortSignal;
  onProgress: (sent: number) => void;
};

export type UploadRunner = (upload: Upload, hooks: UploadHooks) => Promise<UploadResult>;

/** Gleichzeitige Uploads: genug für volle Leitungen, wenig genug für den Server (N-2). */
export const MAX_PARALLEL_UPLOADS = 3;

const sameTarget = (a: UploadTarget, b: UploadTarget) =>
  a.kind === "asset"
    ? b.kind === "asset" && a.project === b.project
    : b.kind === "version" && a.asset.id === b.asset.id;

/** Dieselbe Datei (Name, Größe, Änderungszeit) am selben Ziel: Zweimal gewählt oder abgelegt, ist es ein Upload. */
const isSame = (upload: Upload, file: File, target: UploadTarget) =>
  upload.file.name === file.name &&
  upload.file.size === file.size &&
  upload.file.lastModified === file.lastModified &&
  sameTarget(upload.target, target);

/** Läuft oder wartet noch etwas? */
export const isActive = (uploads: readonly Upload[]) =>
  uploads.some((upload) => upload.status === "queued" || upload.status === "uploading");

export function createUploadQueue(options: {
  run: UploadRunner;
  concurrency?: number;
  /** Nach jedem erfolgreichen Upload. */
  onDone?: (upload: Upload & { result: UploadResult }) => void;
  /**
   * Verwirft den gespeicherten Stand eines abgebrochenen oder aus der Liste genommenen Uploads, der nicht fertig war
   * (auf dem Server und lokal). Bei einem laufenden erst, wenn sein Lauf geendet hat.
   */
  onDiscard?: (upload: Upload) => Promise<void> | void;
}) {
  const { run, concurrency = MAX_PARALLEL_UPLOADS, onDone, onDiscard } = options;
  let uploads: readonly Upload[] = [];
  let nextId = 1;
  const controllers = new Map<number, AbortController>();
  /** Je laufendem Upload: erfüllt, sobald sein Lauf geendet hat. */
  const runs = new Map<number, Promise<void>>();
  const listeners = new Set<() => void>();

  function set(next: readonly Upload[]) {
    uploads = next;
    for (const listener of [...listeners]) listener();
  }

  /** Ändert einen Upload, solange er noch in der Liste steht (ein abgebrochener meldet nichts mehr). */
  function patch(id: number, fields: Partial<Upload>) {
    if (!uploads.some((upload) => upload.id === id)) return;
    set(uploads.map((upload) => (upload.id === id ? { ...upload, ...fields } : upload)));
  }

  /** Startet wartende Uploads, bis `concurrency` laufen. */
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
      // Abgebrochen: `cancel` hat den Upload schon aus der Liste genommen, sein Ausgang zählt nicht mehr.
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

  /** Verwirft den Stand eines Uploads, der die Liste verlässt, ohne fertig zu sein; Fehler dabei zählen nicht. */
  async function discard(upload: Upload) {
    if (!onDiscard || upload.status === "done") return;
    await runs.get(upload.id);
    try {
      await onDiscard(upload);
    } catch {
      // Bleibt der Stand auf dem Server liegen, räumt der Server ihn nach 7 Tagen auf.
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
     * Hängt jede Datei als eigenen Upload an. Steht dieselbe Datei für dasselbe Ziel schon in der Liste und ist nicht
     * fertig, kommt sie nicht noch einmal dazu: Ein fehlgeschlagener Upload wird stattdessen erneut versucht.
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
     * Bricht einen laufenden Upload ab bzw. nimmt einen wartenden, fertigen oder fehlgeschlagenen aus der Liste. Erfüllt,
     * sobald sein Stand verworfen ist (`onDiscard`).
     */
    cancel(id: number): Promise<void> {
      const upload = uploads.find((candidate) => candidate.id === id);
      controllers.get(id)?.abort();
      set(uploads.filter((candidate) => candidate.id !== id));
      pump();
      return upload ? discard(upload) : Promise.resolve();
    },

    /** Versucht einen fehlgeschlagenen Upload noch einmal. */
    retry,

    /** Versucht alle fehlgeschlagenen Uploads noch einmal, deren Fehler `resumable` ist (z. B. wieder online). */
    retryFailed(resumable: (error: Error) => boolean) {
      for (const upload of uploads) {
        if (upload.status === "error" && upload.error && resumable(upload.error)) {
          retry(upload.id);
        }
      }
    },

    /** Nimmt die fertigen Uploads aus der Liste. */
    clearFinished() {
      set(uploads.filter((upload) => upload.status !== "done"));
    },

    /** Bricht alles ab und leert die Liste. Erfüllt, sobald der Stand aller Uploads verworfen ist (`onDiscard`). */
    async cancelAll(): Promise<void> {
      const removed = uploads;
      for (const controller of controllers.values()) controller.abort();
      set([]);
      await Promise.all(removed.map(discard));
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
