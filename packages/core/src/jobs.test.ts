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
  failJob,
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
  test("does jobs and retries errors with backoff up to the limit", async () => {
    const calls: string[] = [];
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        ok: async (p) => {
          calls.push(`ok:${p.n}`);
        },
        broken: async () => {
          calls.push("broken");
          throw new Error("does not work");
        },
      },
    });
    enqueueJob(db, { type: "ok", payload: { n: 1 } });
    enqueueJob(db, { type: "broken", payload: {}, maxAttempts: 3 });
    enqueueJob(db, { type: "unknown", payload: {}, maxAttempts: 1 });

    await worker.drain();

    expect(calls).toEqual(["ok:1", "broken", "broken", "broken"]);
    expect(
      jobRows().map((j) => [j.type, j.status, j.attempts, j.errorCode, j.errorParams, j.error]),
    ).toEqual([
      ["ok", "done", 1, null, null, null],
      ["broken", "failed", 3, "job_failed", { detail: "does not work" }, "does not work"],
      ["unknown", "failed", 1, "unknown_job_type", { type: "unknown" }, expect.any(String)],
    ]);
  });

  test("a JobError with `final` is not retried; neither is an unknown type", async () => {
    let runs = 0;
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        tooLarge: async () => {
          runs++;
          throw new JobError("image_too_large", "too large", { params: { maxMb: 1 }, final: true });
        },
      },
    });
    enqueueJob(db, { type: "tooLarge", payload: {} });
    enqueueJob(db, { type: "unknown", payload: {} });
    await worker.drain();
    expect(runs).toBe(1);
    expect(jobRows().map((j) => [j.status, j.attempts, j.errorCode])).toEqual([
      ["failed", 1, "image_too_large"],
      ["failed", 1, "unknown_job_type"],
    ]);
  });

  test("Kiste's own messages (DomainError) do not go into the error as `detail`, only their code", async () => {
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        gone: async () => {
          throw new DomainError("not_found", "Version not found");
        },
      },
    });
    enqueueJob(db, { type: "gone", payload: {}, maxAttempts: 1 });
    await worker.drain();
    expect(jobRows()[0]).toMatchObject({
      status: "failed",
      errorCode: "job_failed",
      errorParams: { detail: "not_found" },
    });
  });

  test("a successful attempt clears the previous one's error", async () => {
    let runs = 0;
    const worker = createWorker({
      db,
      backoffMs: 0,
      handlers: {
        flaky: async () => {
          if (++runs === 1) throw new Error("once");
        },
      },
    });
    enqueueJob(db, { type: "flaky", payload: {} });
    await worker.drain();
    expect(jobRows()[0]).toMatchObject({
      status: "done",
      attempts: 2,
      error: null,
      errorCode: null,
      errorParams: null,
    });
  });

  test("a hanging job ends as `failed` after its time limit, the queue keeps going", async () => {
    const order: string[] = [];
    const worker = createWorker({
      db,
      backoffMs: 0,
      timeLimits: { hangs: 20 },
      handlers: {
        hangs: () => {
          order.push("hangs");
          return new Promise(() => {}); // never finishes
        },
        ok: async () => {
          order.push("ok");
        },
      },
    });
    enqueueJob(db, { type: "hangs", payload: {} });
    enqueueJob(db, { type: "ok", payload: {} });
    await worker.drain();
    expect(order).toEqual(["hangs", "ok"]);
    expect(
      jobRows().map((j) => [j.type, j.status, j.attempts, j.errorCode, j.errorParams]),
    ).toEqual([
      // A time limit is not retried: the image stays the same.
      ["hangs", "failed", 1, "job_timeout", { seconds: 1 }],
      ["ok", "done", 1, null, null],
    ]);
  });

  test("time limits must be shorter than the lease", () => {
    expect(() => createWorker({ db, handlers: {}, leaseMs: 1000, timeLimitMs: 1000 })).toThrow(
      /shorter/,
    );
    expect(() =>
      createWorker({ db, handlers: {}, leaseMs: 1000, timeLimitMs: 500, timeLimits: { x: 2000 } }),
    ).toThrow(/x/);
  });

  test("backoff moves the next attempt into the future", async () => {
    const worker = createWorker({
      db,
      backoffMs: 60_000,
      handlers: {
        broken: async () => {
          throw new Error("x");
        },
      },
    });
    enqueueJob(db, { type: "broken", payload: {} });
    await worker.drain();
    const [job] = jobRows();
    expect(job?.status).toBe("pending");
    expect(job?.runAfter.getTime()).toBeGreaterThan(Date.now() + 50_000);
  });

  test("restart during a job: the job runs again", async () => {
    enqueueJob(db, { type: "long", payload: {} });
    claimJob(db, 10 * 60 * 1000); // a worker took it, then the process is gone
    expect(jobRows()[0]?.status).toBe("running");

    let runs = 0;
    const worker = createWorker({
      db,
      pollMs: 5,
      handlers: {
        long: async () => {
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

  test("a database error while claiming does not end the worker: it keeps polling", async () => {
    enqueueJob(db, { type: "x", payload: {} });
    // Due only once the database is locked: the first poll in `start()` finds nothing and stays a read.
    db.update(schema.jobs)
      .set({ runAfter: new Date(Date.now() + 20) })
      .run();
    const other = new Database(join(dir, "kiste.db"));
    db.$client.pragma("busy_timeout = 0"); // the claim fails at once with SQLITE_BUSY
    const errors: unknown[] = [];
    let runs = 0;
    const worker = createWorker({
      db,
      pollMs: 5,
      backoffMs: 5,
      onPollError: (err) => errors.push(err),
      handlers: {
        x: async () => {
          runs++;
        },
      },
    });
    worker.start();
    other.prepare("BEGIN IMMEDIATE").run();
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(errors.length).toBeGreaterThan(0);
      expect(runs).toBe(0);
    } finally {
      other.prepare("ROLLBACK").run();
      other.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    await worker.stop();

    expect(runs).toBe(1);
    expect(jobRows()[0]?.status).toBe("done");
  });

  test("an expired lease releases a hanging job", () => {
    enqueueJob(db, { type: "x", payload: {} });
    claimJob(db, 1000);
    expect(claimJob(db, 1000)).toBeUndefined();
    expect(claimJob(db, 1000, new Date(Date.now() + 2000))?.attempts).toBe(2);
  });

  test("an expired lease without attempts left: failed instead of handed out again", () => {
    enqueueJob(db, { type: "x", payload: {}, maxAttempts: 2 });
    const later = (s: number) => new Date(Date.now() + s * 1000);
    expect(claimJob(db, 1000)?.attempts).toBe(1);
    expect(claimJob(db, 1000, later(2))?.attempts).toBe(2);
    // The second worker is gone too: the job may be crashing it, a third attempt does not come.
    expect(claimJob(db, 1000, later(4))).toBeUndefined();
    expect(jobRows()[0]).toMatchObject({
      status: "failed",
      attempts: 2,
      lockedUntil: null,
      errorCode: "job_interrupted",
    });
  });

  test("a job that keeps getting lost ends after 2 attempts, even with 5 allowed; ordinary errors keep all 5", () => {
    // Default `maxAttempts` (5): the process died twice in the middle of the job.
    enqueueJob(db, { type: "crashes", payload: {} });
    expect(claimJob(db, 60_000)?.attempts).toBe(1);
    expect(releaseRunningJobs(db)).toBe(1);
    expect(claimJob(db, 60_000)?.attempts).toBe(2);
    expect(releaseRunningJobs(db)).toBe(0);
    expect(jobRows()[0]).toMatchObject({ status: "failed", errorCode: "job_interrupted" });
    // The same with an expired lease instead of a restart.
    const later = (s: number) => new Date(Date.now() + s * 1000);
    enqueueJob(db, { type: "hangs", payload: {} });
    expect(claimJob(db, 1000)?.attempts).toBe(1);
    expect(claimJob(db, 1000, later(2))?.attempts).toBe(2);
    expect(claimJob(db, 1000, later(4))).toBeUndefined();
    expect(jobRows()[1]).toMatchObject({ status: "failed", errorCode: "job_interrupted" });
    // An error that is reported normally is retried up to `maxAttempts`.
    const job = enqueueJob(db, { type: "fails", payload: {} });
    for (let attempt = 1; attempt <= 5; attempt++) {
      const claimed = claimJob(db, 60_000);
      expect(claimed).toMatchObject({ id: job.id, attempts: attempt });
      if (claimed) failJob(db, claimed, { code: "job_failed", message: "x" }, 0);
    }
    expect(jobRows()[2]).toMatchObject({ status: "failed", attempts: 5, errorCode: "job_failed" });
  });

  test("a run without work does not write: it works even while another connection is writing", () => {
    enqueueJob(db, { type: "later", payload: {}, maxAttempts: 1 });
    claimJob(db, 60_000); // running, lease still valid: nothing due, nothing to give up
    const other = new Database(join(dir, "kiste.db"));
    db.$client.pragma("busy_timeout = 0"); // a write attempt would fail at once with SQLITE_BUSY
    other.prepare("BEGIN IMMEDIATE").run();
    try {
      expect(claimJob(db, 60_000)).toBeUndefined();
    } finally {
      other.prepare("ROLLBACK").run();
      other.close();
    }
  });

  test("on start: release running jobs, those without attempts left as failed", () => {
    enqueueJob(db, { type: "again", payload: {}, maxAttempts: 2 });
    enqueueJob(db, { type: "last", payload: {}, maxAttempts: 1 });
    claimJob(db, 60_000);
    claimJob(db, 60_000);
    expect(releaseRunningJobs(db)).toBe(1);
    expect(jobRows().map((j) => [j.type, j.status, j.errorCode])).toEqual([
      ["again", "pending", null],
      ["last", "failed", "job_interrupted"],
    ]);
  });

  test("error for display: code with parameters, the stored text for old rows", () => {
    const job = enqueueJob(db, { type: "x", payload: {} });
    expect(jobErrorOf(job)).toBeUndefined();
    expect(jobErrorOf({ ...job, error: "Image too large for thumbnails" })).toBe(
      "Image too large for thumbnails",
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
    const asset = createAsset(db, { project: project.id, name: "Image" });
    return createVersion(db, {
      assetId: asset.id,
      files: [{ path: "image.png", sha256: stored.sha256, role: "main" }],
      renditions,
    });
  }

  const dimensions = async (sha256: string) => {
    const meta = await sharp(await buffer(await blobs.get(sha256))).metadata();
    return [meta.format, meta.width, meta.height];
  };

  test("creates the thumbnail that lists show", () => {
    expect(thumbnailKinds).toContain(LIST_THUMBNAIL_KIND);
  });

  test("creates WebP with 256 and 1024 px edge length and metadata", async () => {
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

  test("small images are not enlarged", async () => {
    const version = await imageVersion(64, 48);
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    const { items } = renditionStatus(db, version.id);
    expect(await dimensions(items[0]?.sha256 ?? "")).toEqual(["webp", 64, 48]);
  });

  test("supplied thumbnails are not overwritten, not even on regeneration", async () => {
    const own = await blobs.put(Readable.from(["my thumbnail"]));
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

  test("hanging thumbnail job: `failed` after the time limit, the queue keeps going", async () => {
    expect(VERSION_JOB_TIME_LIMITS[JOB_TYPES.thumbnail]).toBe(THUMBNAIL_TIME_LIMIT_MS);
    const stuck = await imageVersion(32, 32);
    const next = await imageVersion(16, 16);
    // Storage never delivers the first version's file (hangs), the second's at once.
    const stuckSha = getVersionById(db, stuck.id).files[0]?.sha256;
    const hanging: BlobStore = {
      ...blobs,
      get: (sha256) => (sha256 === stuckSha ? new Promise(() => {}) : blobs.get(sha256)),
    };
    // The thumbnail job of the first one (its metadata job would hang too), then one of the second version that is not
    // subject to the short limit: so the result does not depend on how fast sharp is on the CI runner.
    enqueueJob(db, { type: JOB_TYPES.thumbnail, ref: stuck.id, payload: { versionId: stuck.id } });
    enqueueJob(db, { type: JOB_TYPES.metadata, ref: next.id, payload: { versionId: next.id } });
    await createWorker({
      db,
      handlers: versionJobHandlers(db, hanging),
      // Short instead of the real 2 minutes; the test does not measure time, it only waits for it.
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

  test("after the time limit the thumbnail job writes nothing more", async () => {
    const version = await imageVersion(32, 32);
    const controller = new AbortController();
    // The time limit runs out while the file is being read.
    const late: BlobStore = {
      ...blobs,
      get: async (sha256) => {
        controller.abort(new Error("Time limit"));
        return blobs.get(sha256);
      },
    };
    await expect(createThumbnails(db, late, version.id, controller.signal)).rejects.toThrow(
      "Time limit",
    );
    expect(renditionStatus(db, version.id).items).toEqual([]);
  });

  test("file missing from storage: warning and job error as `blob_missing`, no sentence", async () => {
    const gone = "d".repeat(64);
    registerBlob(db, { sha256: gone, size: 10, mime: "image/png" }); // the row exists, the file does not
    const project = createProject(db, { name: "Gone" });
    const asset = createAsset(db, { project: project.id, name: "Vanished" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "gone.png", sha256: gone, role: "main" }],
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
    expect(shown).not.toMatch(/not found|missing from storage/);
  });

  test("image too large: failed for good with a code, without retrying", async () => {
    const big = "e".repeat(64);
    registerBlob(db, { sha256: big, size: 200 * 1024 * 1024, mime: "image/png" });
    const project = createProject(db, { name: "Large" });
    const asset = createAsset(db, { project: project.id, name: "Huge" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "huge.png", sha256: big, role: "main" }],
    });
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs), backoffMs: 0 }).drain();
    expect(renditionStatus(db, version.id)).toMatchObject({
      status: "failed",
      error: { code: "image_too_large", params: { maxMb: 100 } },
    });
    expect(jobRows().find((j) => j.type === JOB_TYPES.thumbnail)?.attempts).toBe(1);
    // The metadata job reports it as a warning, also as a code.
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
  ])("canThumbnail(%j) is %s", (mime, expected) => {
    expect(canThumbnail(mime)).toBe(expected);
  });

  test("PNG with `image/png; charset=binary`: stored as `image/png`, with thumbnails", async () => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: "#08f" },
    })
      .png()
      .toBuffer();
    const stored = await blobs.put(Readable.from([png]));
    registerBlob(db, { ...stored, mime: "image/png; charset=binary" });
    const asset = createAsset(db, {
      project: createProject(db, { name: "P" }).id,
      name: "Image",
    });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "image.png", sha256: stored.sha256, role: "main" }],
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

  test("a row with an old MIME type including parameters also gets thumbnails (e.g. before the migration)", async () => {
    const version = await imageVersion(64, 48);
    // Like a blob from before the normalization: written past the helper.
    db.update(schema.blobs).set({ mime: "image/png; charset=binary" }).run();
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(renditionStatus(db, version.id).status).toBe("done");
  });

  test("both thumbnails supplied → no thumbnail job", async () => {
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

describe("Regenerating renditions and metadata", () => {
  const fixture = (name: string) =>
    readFileSync(new URL(`../test/fixtures/${name}`, import.meta.url));

  /** A `.blend` with a supplied preview `preview-glb` (box.glb), as from Blender; without jobs. */
  async function blendVersion() {
    const blend = await blobs.put(Readable.from(["BLENDER-v400 placeholder"]));
    registerBlob(db, { ...blend, mime: "application/x-blender" });
    const glb = await blobs.put(Readable.from([fixture("box.glb")]));
    registerBlob(db, { ...glb, mime: "model/gltf-binary" });
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "Ship" });
    return createVersion(db, {
      assetId: asset.id,
      files: [{ path: "ship.blend", sha256: blend.sha256, role: "main" }],
      renditions: [{ kind: PREVIEW_GLB_KIND, sha256: glb.sha256 }],
    });
  }

  test("queues thumbnail and metadata job; the status display follows the thumbnail job", async () => {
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

  test("catches up on dimensions and polycount from the preview if they were missing", async () => {
    const version = await blendVersion();
    // This is what a version from before preview evaluation looks like: the job ran and found nothing.
    expect(getVersionById(db, version.id).metadata).toEqual({});

    regenerateRenditions(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();

    expect(getVersionById(db, version.id).metadata.auto).toMatchObject({
      model: { triangles: 12, boundingBox: { size: [2, 1, 0.5] }, source: "preview-glb" },
    });
    // The supplied preview stays, like every supplied rendition.
    expect(renditionStatus(db, version.id).items.map((r) => [r.kind, r.source])).toEqual([
      [PREVIEW_GLB_KIND, "uploaded"],
    ]);
  });

  test("after creation the metadata job reads a .blend's preview", async () => {
    const version = await blendVersion();
    enqueueVersionJobs(db, version.id);
    await createWorker({ db, handlers: versionJobHandlers(db, blobs) }).drain();
    expect(getVersionById(db, version.id).metadata.auto).toMatchObject({
      model: { triangles: 12, source: "preview-glb" },
    });
  });

  test("both jobs in one transaction: if the second fails, discarding the generated renditions does not happen either", async () => {
    const version = await imageVersionWithThumbnails();
    db.$client.exec(`
      CREATE TRIGGER no_metadata_job BEFORE INSERT ON jobs WHEN NEW.type = '${JOB_TYPES.metadata}'
      BEGIN SELECT RAISE(ABORT, 'no metadata job'); END`);

    expect(() => regenerateRenditions(db, version.id)).toThrow("no metadata job");
    expect(jobRows()).toEqual([]);
    expect(renditionStatus(db, version.id).items.map((r) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
  });

  /** An image with generated thumbnails, without open jobs. */
  async function imageVersionWithThumbnails() {
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#f80" } })
      .png()
      .toBuffer();
    const stored = await blobs.put(Readable.from([png]));
    registerBlob(db, { ...stored, mime: "image/png" });
    const asset = createAsset(db, { project: createProject(db, { name: "Q" }).id, name: "Image" });
    const version = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "image.png", sha256: stored.sha256, role: "main" }],
    });
    await createThumbnails(db, blobs, version.id);
    return version;
  }
});
