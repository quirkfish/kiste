// Warteschlange für Uploads: begrenzt die gleichzeitigen, führt Buch über Stand und Fortschritt und kennt
// weder das Netz noch React. Was ein einzelner Upload tut, bestimmt der `run`, den der Aufrufer mitgibt.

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

/** Läuft oder wartet noch etwas? */
export const isActive = (uploads: readonly Upload[]) =>
  uploads.some((upload) => upload.status === "queued" || upload.status === "uploading");

export function createUploadQueue(options: {
  run: UploadRunner;
  concurrency?: number;
  /** Nach jedem erfolgreichen Upload. */
  onDone?: (upload: Upload & { result: UploadResult }) => void;
}) {
  const { run, concurrency = MAX_PARALLEL_UPLOADS, onDone } = options;
  let uploads: readonly Upload[] = [];
  let nextId = 1;
  const controllers = new Map<number, AbortController>();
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
    }
    pump();
    if (finished) onDone?.(finished);
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => uploads,

    /** Hängt jede Datei als eigenen Upload an. */
    add(files: File[], target: UploadTarget) {
      set([
        ...uploads,
        ...files.map((file): Upload => ({ id: nextId++, file, target, status: "queued", sent: 0 })),
      ]);
      pump();
    },

    /** Bricht einen laufenden Upload ab bzw. nimmt einen wartenden, fertigen oder fehlgeschlagenen aus der Liste. */
    cancel(id: number) {
      controllers.get(id)?.abort();
      set(uploads.filter((upload) => upload.id !== id));
      pump();
    },

    /** Versucht einen fehlgeschlagenen Upload noch einmal. */
    retry(id: number) {
      if (uploads.find((upload) => upload.id === id)?.status !== "error") return;
      patch(id, { status: "queued", error: undefined });
      pump();
    },

    /** Nimmt die fertigen Uploads aus der Liste. */
    clearFinished() {
      set(uploads.filter((upload) => upload.status !== "done"));
    },

    /** Bricht alles ab und leert die Liste. */
    cancelAll() {
      for (const controller of controllers.values()) controller.abort();
      set([]);
    },
  };
}

export type UploadQueue = ReturnType<typeof createUploadQueue>;
