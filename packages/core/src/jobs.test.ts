import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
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
  openDb,
  registerBlob,
  schema,
} from "./db/index.ts";
import { LIST_THUMBNAIL_KIND } from "./index.ts";
import {
  createWorker,
  enqueueVersionJobs,
  regenerateRenditions,
  renditionStatus,
  versionJobHandlers,
} from "./jobs.ts";
import { type BlobStore, createLocalBlobStore } from "./storage.ts";
import { thumbnailKinds } from "./thumbnails.ts";

let db: Db;
let blobs: BlobStore;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "kiste-jobs-"));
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
    expect(jobRows().map((j) => [j.type, j.status, j.attempts, j.error])).toEqual([
      ["ok", "done", 1, null],
      ["kaputt", "failed", 3, "geht nicht"],
      ["unbekannt", "failed", 1, "Unbekannter Job-Typ „unbekannt“"],
    ]);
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
