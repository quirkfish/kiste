import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import Database from "better-sqlite3";
import sharp from "sharp";
import { beforeEach, describe, expect, test } from "vitest";
import {
  claimJob,
  createAsset,
  createProject,
  createVersion,
  type Db,
  enqueueJob,
  getVersionById,
  JobError,
  openDb,
  registerBlob,
  releaseRunningJobs,
  schema,
} from "./db/index.ts";
import { DomainError, LIST_THUMBNAIL_KIND, PREVIEW_GLB_KIND } from "./index.ts";
import {
  createWorker,
  enqueueVersionJobs,
  JOB_TYPES,
  jobErrorOf,
  regenerateRenditions,
  renditionStatus,
  VERSION_JOB_TIME_LIMITS,
  versionJobHandlers,
} from "./jobs.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";
import {
  canThumbnail,
  createThumbnails,
  THUMBNAIL_TIME_LIMIT_MS,
  thumbnailKinds,
} from "./thumbnails.ts";

let db: Db;
let blobs: BlobStore;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kiste-jobs-"));
  db = openDb(dir);
  blobs = createLocalBlobStore(join(dir, "blobs"));
});

const jobRows = () => db.select().from(schema.jobs).all();

describe("Worker", () => {
  test("erledigt Jobs und wiederholt Fehler mit Backoff bis zum Limit", async () => {
    const calls: string[] = [];
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        ok: async (p) => {
          calls.push(`ok:${p.n}`);
        },
        kaputt: async () => {
          calls.push("kaputt");
          throw new Error("geht nicht");
        },
      },
    });
    enqueueJob(db, { type: "ok", payload: { n: 1 } });
    enqueueJob(db, { type: "kaputt", payload: {}, maxAttempts: 3 });
    enqueueJob(db, { type: "unbekannt", payload: {}, maxAttempts: 1 });

    await worker.drain();

    expect(calls).toEqual(["ok:1", "kaputt", "kaputt", "kaputt"]);
    expect(
      jobRows().map((j) => [j.type, j.status, j.attempts, j.errorCode, j.errorParams, j.error]),
    ).toEqual([
      ["ok", "done", 1, null, null, null],
      ["kaputt", "failed", 3, "job_failed", { detail: "geht nicht" }, "geht nicht"],
      ["unbekannt", "failed", 1, "unknown_job_type", { type: "unbekannt" }, expect.any(String)],
    ]);
  });

  test("ein JobError mit `final` wird nicht wiederholt; ein unbekannter Typ auch nicht", async () => {
    let runs = 0;
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        zuGross: async () => {
          runs++;
          throw new JobError("image_too_large", "zu groß", { params: { maxMb: 1 }, final: true });
        },
      },
    });
    enqueueJob(db, { type: "zuGross", payload: {} });
    enqueueJob(db, { type: "unbekannt", payload: {} });
    await worker.drain();
    expect(runs).toBe(1);
    expect(jobRows().map((j) => [j.status, j.attempts, j.errorCode])).toEqual([
      ["failed", 1, "image_too_large"],
      ["failed", 1, "unknown_job_type"],
    ]);
  });

  test("Meldungen von Kiste selbst (DomainError, deutsch) kommen nicht als `detail` in den Fehler, nur ihr Code", async () => {
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        weg: async () => {
          throw new DomainError("not_found", "Version nicht gefunden");
        },
      },
    });
    enqueueJob(db, { type: "weg", payload: {}, maxAttempts: 1 });
    await worker.drain();
    expect(jobRows()[0]).toMatchObject({
      status: "failed",
      errorCode: "job_failed",
      errorParams: { detail: "not_found" },
    });
  });

  test("ein erfolgreicher Versuch löscht den Fehler des vorigen", async () => {
    let runs = 0;
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        wackelig: async () => {
          if (++runs === 1) throw new Error("einmal");
        },
      },
    });
    enqueueJob(db, { type: "wackelig", payload: {} });
    await worker.drain();
    expect(jobRows()[0]).toMatchObject({
      status: "done",
      attempts: 2,
      error: null,
      errorCode: null,
      errorParams: null,
    });
  });

  test("ein hängender Job endet nach seinem Zeitlimit als `failed`, die Warteschlange läuft weiter", async () => {
    const order: string[] = [];
    const worker = createWorker({
      db,
      backoffMs: 0,
      timeLimits: { haengt: 20 },
      handlers: {
        haengt: () => {
          order.push("haengt");
          return new Promise(() => {}); // wird nie fertig
        },
        ok: async () => {
          order.push("ok");
        },
      },
    });
    enqueueJob(db, { type: "haengt", payload: {} });
    enqueueJob(db, { type: "ok", payload: {} });
    await worker.drain();
    expect(order).toEqual(["haengt", "ok"]);
    expect(
      jobRows().map((j) => [j.type, j.status, j.attempts, j.errorCode, j.errorParams]),
    ).toEqual([
      // Ein Zeitlimit wird nicht wiederholt: Das Bild bleibt dasselbe.
      ["haengt", "failed", 1, "job_timeout", { seconds: 1 }],
      ["ok", "done", 1, null, null],
    ]);
  });

  test("Zeitlimits müssen kürzer sein als die Sperre", () => {
    expect(() => createWorker({ db, handlers: {}, leaseMs: 1000, timeLimitMs: 1000 })).toThrow(
      /kürzer/,
    );
    expect(() =>
      createWorker({ db, handlers: {}, leaseMs: 1000, timeLimitMs: 500, timeLimits: { x: 2000 } }),
    ).toThrow(/x/);
  });

  test("Backoff verschiebt den nächsten Versuch in die Zukunft", async () => {
    const worker = createWorker({
      db,
      backoffMs: 60_000,
      handlers: {
        kaputt: async () => {
          throw new Error("x");
        },
      },
    });
    enqueueJob(db, { type: "kaputt", payload: {} });
    await worker.drain();
    const [job] = jobRows();
    expect(job?.status).toBe("pending");
    expect(job?.runAfter.getTime()).toBeGreaterThan(Date.now() + 50_000);
  });

  test("Neustart während eines Jobs: der Job läuft erneut", async () => {
    enqueueJob(db, { type: "lang", payload: {} });
    claimJob(db, 10 * 60 * 1000); // ein Worker hat ihn genommen, dann ist der Prozess weg
    expect(jobRows()[0]?.status).toBe("running");

    let runs = 0;
    const worker = createWorker({
      db,
      pollMs: 5,
      handlers: {
        lang: async () => {
          runs++;
        },
      },
    });
    worker.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await worker.stop();

    expect(runs).toBe(1);
    expect(jobRows()[0]).toMatchObject({ status: "done", attempts: 2 });
  });

  test("abgelaufene Sperre gibt einen hängenden Job frei", () => {
    enqueueJob(db, { type: "x", payload: {} });
    claimJob(db, 1000);
    expect(claimJob(db, 1000)).toBeUndefined();
    expect(claimJob(db, 1000, new Date(Date.now() + 2000))?.attempts).toBe(2);
  });

  test("abgelaufene Sperre ohne Versuche mehr: gescheitert statt noch einmal vergeben", () => {
    enqueueJob(db, { type: "x", payload: {}, maxAttempts: 2 });
    const later = (s: number) => new Date(Date.now() + s * 1000);
    expect(claimJob(db, 1000)?.attempts).toBe(1);
    expect(claimJob(db, 1000, later(2))?.attempts).toBe(2);
    // Auch der zweite Worker ist weg: Der Job bringt ihn womöglich zum Absturz, ein dritter Versuch kommt nicht.
    expect(claimJob(db, 1000, later(4))).toBeUndefined();
    expect(jobRows()[0]).toMatchObject({
      status: "failed",
      attempts: 2,
      lockedUntil: null,
      errorCode: "job_interrupted",
    });
  });

  test("ein Durchlauf ohne Arbeit schreibt nicht: er geht auch, während eine andere Verbindung schreibt", () => {
    enqueueJob(db, { type: "später", payload: {}, maxAttempts: 1 });
    claimJob(db, 60_000); // läuft, Sperre noch gültig: nichts fällig, nichts aufzugeben
    const other = new Database(join(dir, "kiste.db"));
    db.$client.pragma("busy_timeout = 0"); // ein Schreibversuch scheiterte sofort mit SQLITE_BUSY
    other.prepare("BEGIN IMMEDIATE").run();
    try {
      expect(claimJob(db, 60_000)).toBeUndefined();
    } finally {
      other.prepare("ROLLBACK").run();
      other.close();
    }
  });

  test("beim Start: laufende Jobs wieder freigeben, ohne Versuche mehr als gescheitert", () => {
    enqueueJob(db, { type: "noch", payload: {}, maxAttempts: 2 });
    enqueueJob(db, { type: "letzter", payload: {}, maxAttempts: 1 });
    claimJob(db, 60_000);
    claimJob(db, 60_000);
    expect(releaseRunningJobs(db)).toBe(1);
    expect(jobRows().map((j) => [j.type, j.status, j.errorCode])).toEqual([
      ["noch", "pending", null],
      ["letzter", "failed", "job_interrupted"],
    ]);
  });

  test("Fehler für die Anzeige: Code mit Parametern, bei alten Zeilen der gespeicherte Text", () => {
    const job = enqueueJob(db, { type: "x", payload: {} });
    expect(jobErrorOf(job)).toBeUndefined();
    expect(jobErrorOf({ ...job, error: "Bild zu groß für Thumbnails" })).toBe(
      "Bild zu groß für Thumbnails",
    );
    expect(
      jobErrorOf({ ...job, error: "x", errorCode: "job_timeout", errorParams: { seconds: 120 } }),
    ).toEqual({ code: "job_timeout", params: { seconds: 120 } });
    expect(jobErrorOf({ ...job, error: "x", errorCode: "job_interrupted" })).toEqual({
      code: "job_interrupted",
    });
  });
});

describe("Thumbnails", () => {
  async function imageVersion(
    width: number,
    height: number,
    renditions: { kind: string; sha256: string }[] = [],
  ) {
    const png = await sharp({ create: { width, height, channels: 3, background: "#f80" } })
      .png()
      .toBuffer();
    const stored = await blobs.put(Readable.from([png]));
    registerBlob(db, { ...stored, mime: "image/png" });
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "Bild" });
    return createVersion(db, {
      assetId: asset.id,
      files: [{ path: "bild.png", sha256: stored.sha256, role: "main" }],
      renditions,
    });
  }

  const dimensions = async (sha256: string) => {
    const meta = await sharp(await buffer(await blobs.get(sha256))).metadata();
    return [meta.format, meta.width, meta.height];
  };

  test("erzeugt das Thumbnail, das Listen anzeigen", () => {
    expect(thumbnailKinds).toContain(LIST_THUMBNAIL_KIND);
  });

  test("erzeugt WebP mit 256 und 1024 px Kantenlänge und Metadaten", async () => {
    const version = await imageVersion(2000, 1000);
    enqueueVersionJobs(db, version.id);
    expect(renditionStatus(db, version.id).status).toBe("pending");

    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();

    const { status, items } = renditionStatus(db, version.id);
    expect(status).toBe("done");
    expect(items.map((r) => [r.kind, r.source, r.mime])).toEqual([
      ["thumb-1024", "generated", "image/webp"],
      ["thumb-256", "generated", "image/webp"],
    ]);
    expect(await dimensions(items[0]?.sha256 ?? "")).toEqual(["webp", 1024, 512]);
    expect(await dimensions(items[1]?.sha256 ?? "")).toEqual(["webp", 256, 128]);
    expect(getVersionById(db, version.id).metadata.auto).toMatchObject({ image: { width: 2000 } });
  });

  test("kleine Bilder werden nicht vergrößert", async () => {
    const version = await imageVersion(64, 48);
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    const { items } = renditionStatus(db, version.id);
    expect(await dimensions(items[0]?.sha256 ?? "")).toEqual(["webp", 64, 48]);
  });

  test("mitgelieferte Thumbnails werden nicht überschrieben, auch nicht beim Neu-Erzeugen", async () => {
    const own = await blobs.put(Readable.from(["mein thumbnail"]));
    registerBlob(db, { ...own, mime: "image/webp" });
    const version = await imageVersion(800, 600, [{ kind: "thumb-256", sha256: own.sha256 }]);
    const worker = createWorker({ db, handlers: versionJobHandlers(db, blobs) });

    enqueueVersionJobs(db, version.id);
    await worker.drain();
    regenerateRenditions(db, version.id);
    await worker.drain();

    const { items } = renditionStatus(db, version.id);
    expect(items.map((r) => [r.kind, r.source])).toEqual([
      ["thumb-1024", "generated"],
      ["thumb-256", "uploaded"],
    ]);
    expect(items[1]?.sha256).toBe(own.sha256);
  });

  test("hängender Thumbnail-Job: nach dem Zeitlimit `failed`, die Warteschlange läuft weiter", async () => {
    expect(VERSION_JOB_TIME_LIMITS[JOB_TYPES.thumbnail]).toBe(THUMBNAIL_TIME_LIMIT_MS);
    const stuck = await imageVersion(32, 32);
    const next = await imageVersion(16, 16);
    // Der Speicher liefert die Datei der ersten Version nie (hängt), die der zweiten sofort.
    const stuckSha = getVersionById(db, stuck.id).files[0]?.sha256;
    const hanging: BlobStore = {
      ...blobs,
      get: (sha256) => (sha256 === stuckSha ? new Promise(() => {}) : blobs.get(sha256)),
    };
    // Der Thumbnail-Job der ersten (ihr Metadaten-Job hinge mit), danach einer der zweiten Version, der nicht unter das
    // kurze Limit fällt: So hängt das Ergebnis nicht davon ab, wie schnell sharp auf dem CI-Runner ist.
    enqueueJob(db, { type: JOB_TYPES.thumbnail, ref: stuck.id, payload: { versionId: stuck.id } });
    enqueueJob(db, { type: JOB_TYPES.metadata, ref: next.id, payload: { versionId: next.id } });
    await createWorker({
      db,
      handlers: versionJobHandlers(db, hanging),
      // Kurz statt der echten 2 Minuten; der Test misst nicht die Zeit, er wartet nur darauf.
      timeLimits: { [JOB_TYPES.thumbnail]: 50 },
    }).drain();

    expect(renditionStatus(db, stuck.id)).toEqual({
      status: "failed",
      error: { code: "job_timeout", params: { seconds: 1 } },
      items: [],
    });
    expect(jobRows().map((j) => [j.type, j.status, j.attempts])).toEqual([
      [JOB_TYPES.thumbnail, "failed", 1],
      [JOB_TYPES.metadata, "done", 1],
    ]);
    expect(getVersionById(db, next.id).metadata.auto).toMatchObject({ image: { width: 16 } });
  });

  test("nach Ablauf des Zeitlimits schreibt der Thumbnail-Job nichts mehr", async () => {
    const version = await imageVersion(32, 32);
    const controller = new AbortController();
    // Das Zeitlimit läuft ab, während die Datei gelesen wird.
    const late: BlobStore = {
      ...blobs,
      get: async (sha256) => {
        controller.abort(new Error("Zeitlimit"));
        return blobs.get(sha256);
      },
    };
    await expect(createThumbnails(db, late, version.id, controller.signal)).rejects.toThrow(
      "Zeitlimit",
    );
    expect(renditionStatus(db, version.id).items).toEqual([]);
  });

  test("Datei fehlt im Speicher: Hinweis und Job-Fehler als `blob_missing`, kein deutscher Satz", async () => {
    const gone = "d".repeat(64);
    registerBlob(db, { sha256: gone, size: 10, mime: "image/png" }); // die Zeile gibt es, die Datei nicht
    const project = createProject(db, { name: "Weg" });
    const asset = createAsset(db, { project: project.id, name: "Verschwunden" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "weg.png", sha256: gone, role: "main" }],
    });
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs), backoffMs: 0 }).drain();

    expect(getVersionById(db, version.id).metadata.auto).toEqual({
      warnings: [{ code: "blob_missing" }],
    });
    expect(renditionStatus(db, version.id)).toMatchObject({
      status: "failed",
      error: { code: "blob_missing" },
    });
    const shown = JSON.stringify([
      getVersionById(db, version.id).metadata,
      renditionStatus(db, version.id).error,
    ]);
    expect(shown).not.toMatch(/nicht gefunden|fehlt/);
  });

  test("zu großes Bild: endgültig gescheitert mit Code, ohne Wiederholen", async () => {
    const big = "e".repeat(64);
    registerBlob(db, { sha256: big, size: 200 * 1024 * 1024, mime: "image/png" });
    const project = createProject(db, { name: "Groß" });
    const asset = createAsset(db, { project: project.id, name: "Riesig" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "riesig.png", sha256: big, role: "main" }],
    });
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs), backoffMs: 0 }).drain();
    expect(renditionStatus(db, version.id)).toMatchObject({
      status: "failed",
      error: { code: "image_too_large", params: { maxMb: 100 } },
    });
    expect(jobRows().find((j) => j.type === JOB_TYPES.thumbnail)?.attempts).toBe(1);
    // Der Metadaten-Job meldet es als Hinweis, ebenfalls als Code.
    expect(getVersionById(db, version.id).metadata.auto).toEqual({
      warnings: [{ code: "file_too_large", params: { maxMb: 100 } }],
    });
  });

  test.each([
    ["image/png", true],
    ["image/png; charset=binary", true],
    ["Image/SVG+XML;charset=utf-8", true],
    [" image/jpeg ", true],
    ["image/vnd.adobe.photoshop", false],
    ["application/octet-stream", false],
    ["", false],
  ])("canThumbnail(%j) ist %s", (mime, expected) => {
    expect(canThumbnail(mime)).toBe(expected);
  });

  test("PNG mit `image/png; charset=binary`: gespeichert als `image/png`, mit Thumbnails", async () => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: "#08f" },
    })
      .png()
      .toBuffer();
    const stored = await blobs.put(Readable.from([png]));
    registerBlob(db, { ...stored, mime: "image/png; charset=binary" });
    const asset = createAsset(db, {
      project: createProject(db, { name: "P" }).id,
      name: "Bild",
    });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "bild.png", sha256: stored.sha256, role: "main" }],
    });
    expect(getVersionById(db, version.id).files[0]?.mime).toBe("image/png");

    enqueueVersionJobs(db, version.id);
    expect(jobRows().map((j) => j.type)).toEqual(["metadata.extract", "thumbnail.image"]);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(renditionStatus(db, version.id).items.map((r) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
  });

  test("auch eine Zeile mit altem MIME-Typ samt Parametern bekommt Thumbnails (z. B. vor der Migration)", async () => {
    const version = await imageVersion(64, 48);
    // Wie ein Blob von vor der Normalisierung: am Helfer vorbei geschrieben.
    db.update(schema.blobs).set({ mime: "image/png; charset=binary" }).run();
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(renditionStatus(db, version.id).status).toBe("done");
  });

  test("beide Thumbnails mitgeliefert → kein Thumbnail-Job", async () => {
    const own = await blobs.put(Readable.from(["t"]));
    registerBlob(db, { ...own, mime: "image/webp" });
    const version = await imageVersion(10, 10, [
      { kind: "thumb-256", sha256: own.sha256 },
      { kind: "thumb-1024", sha256: own.sha256 },
    ]);
    enqueueVersionJobs(db, version.id);
    expect(jobRows().map((j) => j.type)).toEqual(["metadata.extract"]);
  });
});

describe("Renditions neu erzeugen und Metadaten", () => {
  const fixture = (name: string) =>
    readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));

  /** Eine `.blend` mit mitgelieferter Vorschau `preview-glb` (box.glb), wie aus Blender; ohne Jobs. */
  async function blendVersion() {
    const blend = await blobs.put(Readable.from(["BLENDER-v400 placeholder"]));
    registerBlob(db, { ...blend, mime: "application/x-blender" });
    const glb = await blobs.put(Readable.from([fixture("box.glb")]));
    registerBlob(db, { ...glb, mime: "model/gltf-binary" });
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "Schiff" });
    return createVersion(db, {
      assetId: asset.id,
      files: [{ path: "schiff.blend", sha256: blend.sha256, role: "main" }],
      renditions: [{ kind: PREVIEW_GLB_KIND, sha256: glb.sha256 }],
    });
  }

  test("reiht Thumbnail- und Metadaten-Job ein, die Anzeige des Stands hängt am Thumbnail-Job", async () => {
    const version = await blendVersion();
    regenerateRenditions(db, version.id);
    expect(jobRows().map((j) => [j.type, j.ref, j.status])).toEqual([
      [JOB_TYPES.thumbnail, version.id, "pending"],
      [JOB_TYPES.metadata, version.id, "pending"],
    ]);
    expect(renditionStatus(db, version.id).status).toBe("pending");
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(jobRows().map((j) => j.status)).toEqual(["done", "done"]);
    expect(renditionStatus(db, version.id)).toMatchObject({ status: "done", error: undefined });
  });

  test("holt Maße und Polycount aus der Vorschau nach, wenn sie bisher fehlten", async () => {
    const version = await blendVersion();
    // So sieht eine Version von vor der Vorschau-Auswertung aus: Der Job lief und fand nichts.
    expect(getVersionById(db, version.id).metadata).toEqual({});

    regenerateRenditions(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();

    expect(getVersionById(db, version.id).metadata.auto).toMatchObject({
      model: { triangles: 12, boundingBox: { size: [2, 1, 0.5] }, source: "preview-glb" },
    });
    // Die mitgelieferte Vorschau bleibt, wie jede mitgelieferte Rendition.
    expect(renditionStatus(db, version.id).items.map((r) => [r.kind, r.source])).toEqual([
      [PREVIEW_GLB_KIND, "uploaded"],
    ]);
  });

  test("nach dem Anlegen liest der Metadaten-Job die Vorschau einer .blend", async () => {
    const version = await blendVersion();
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(getVersionById(db, version.id).metadata.auto).toMatchObject({
      model: { triangles: 12, source: "preview-glb" },
    });
  });

  test("beide Jobs in einer Transaktion: scheitert der zweite, bleibt auch das Verwerfen der erzeugten Renditions aus", async () => {
    const version = await imageVersionWithThumbnails();
    db.$client.exec(`
      CREATE TRIGGER no_metadata_job BEFORE INSERT ON jobs WHEN NEW.type = '${JOB_TYPES.metadata}'
      BEGIN SELECT RAISE(ABORT, 'kein Metadaten-Job'); END`);

    expect(() => regenerateRenditions(db, version.id)).toThrow("kein Metadaten-Job");
    expect(jobRows()).toEqual([]);
    expect(renditionStatus(db, version.id).items.map((r) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
  });

  /** Ein Bild mit erzeugten Thumbnails, ohne offene Jobs. */
  async function imageVersionWithThumbnails() {
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#f80" } })
      .png()
      .toBuffer();
    const stored = await blobs.put(Readable.from([png]));
    registerBlob(db, { ...stored, mime: "image/png" });
    const asset = createAsset(db, { project: createProject(db, { name: "Q" }).id, name: "Bild" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "bild.png", sha256: stored.sha256, role: "main" }],
    });
    await createThumbnails(db, blobs, version.id);
    return version;
  }
});
