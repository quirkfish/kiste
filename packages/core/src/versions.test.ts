import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import {
  createAgent,
  createAsset,
  createCandidateSet,
  createProject,
  createUploadIntent,
  type Db,
  getAsset,
  getBlob,
  getUploadIntent,
  listCandidates,
  listVersions,
  moveAsset,
  openDb,
  registerBlob,
  schema,
  uploadIntentResult,
} from "./db/index.ts";
import { DomainError } from "./index.ts";
import { JOB_TYPES } from "./jobs.ts";
import { createVersions, fulfilUploadIntent, promote } from "./versions.ts";

let db: Db;
let project: string;
const png = "a".repeat(64);
const txt = "b".repeat(64);

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-versions-")), "data"));
  project = createProject(db, { name: "Moonbase" }).id;
  registerBlob(db, { sha256: png, size: 3, mime: "image/png" });
  registerBlob(db, { sha256: txt, size: 3, mime: "text/plain" });
});

const main = (sha256: string, path: string) => ({
  files: [{ path, sha256, role: "main" as const }],
});
/** Jobs per version: kind and version, in queueing order. */
const jobs = () =>
  db
    .select()
    .from(schema.jobs)
    .all()
    .map((j) => [j.type, j.ref]);

describe("createVersions", () => {
  test("new version of an asset: becomes current, metadata and thumbnail job queued", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const created = createVersions(db, {
      kind: "version",
      assetId: asset.id,
      version: main(png, "anchor.png"),
    });
    expect(created.kind).toBe("version");
    expect(created.version.number).toBe(1);
    expect(getAsset(db, asset.id).currentVersion).toBe(1);
    expect(jobs()).toEqual([
      [JOB_TYPES.metadata, created.version.id],
      [JOB_TYPES.thumbnail, created.version.id],
    ]);
  });

  test("new asset with its first version; without an image only the metadata job", () => {
    const created = createVersions(db, {
      kind: "asset",
      asset: { project, name: "Notes" },
      version: main(txt, "notes.txt"),
    });
    expect([created.asset.projectSlug, created.asset.slug]).toEqual(["moonbase", "notes"]);
    expect(created.asset.type).toBe("text");
    expect(created.version.assetId).toBe(created.asset.id);
    expect(jobs()).toEqual([[JOB_TYPES.metadata, created.version.id]]);
  });

  test("new asset with description and tags: all together; an invalid tag creates neither asset nor version nor job", () => {
    const created = createVersions(db, {
      kind: "asset",
      asset: { project, name: "Notes", description: "Calm", tags: ["Style/Rust", "ship"] },
      version: main(txt, "notes.txt"),
    });
    expect(created.asset.tags).toEqual(["ship", "style/rust"]);
    expect(getAsset(db, created.asset.id)).toMatchObject({
      description: "Calm",
      tags: ["ship", "style/rust"],
    });
    const before = jobs();
    expect(() =>
      createVersions(db, {
        kind: "asset",
        asset: { project, name: "Broken", tags: ["good", "broken?"] },
        version: main(txt, "kaputt.txt"),
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Notes"]);
    expect(db.select().from(schema.versions).all()).toHaveLength(1);
    expect(jobs()).toEqual(before);
  });

  test("candidates of a set with creator, jobs per candidate", () => {
    const set = createCandidateSet(db, { project, name: "Run 1" });
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const created = createVersions(
      db,
      {
        kind: "candidates",
        setId: set.id,
        candidates: [main(png, "1.png"), main(png, "2.png")],
      },
      bot.id,
    );
    expect(created.candidates.map((c) => [c.number, c.createdBy])).toEqual([
      [1, bot.id],
      [2, bot.id],
    ]);
    expect(jobs().map(([type]) => type)).toEqual([
      JOB_TYPES.metadata,
      JOB_TYPES.thumbnail,
      JOB_TYPES.metadata,
      JOB_TYPES.thumbnail,
    ]);
  });

  test("if creating fails, there is neither asset nor version nor job", () => {
    const unknown = "c".repeat(64);
    expect(() =>
      createVersions(db, {
        kind: "asset",
        asset: { project, name: "Broken" },
        version: main(unknown, "x.png"),
      }),
    ).toThrow(/Unknown blobs/);
    const asset = createAsset(db, { project, name: "Anchor" });
    expect(() =>
      createVersions(db, { kind: "version", assetId: asset.id, version: main(unknown, "x.png") }),
    ).toThrow(/Unknown blobs/);
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Anchor"]);
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);
  });
});

/** Makes queueing fail from the `n`th job on, like an error in the middle of the transaction. */
const failJobInsertFrom = (n: number) =>
  db.run(
    sql.raw(
      `CREATE TRIGGER jobs_fail BEFORE INSERT ON jobs WHEN (SELECT count(*) FROM jobs) >= ${n - 1} BEGIN SELECT RAISE(ABORT, 'Job kaputt'); END`,
    ),
  );

describe("Jobs in the same transaction", () => {
  test("several candidates: if the second one's job fails, there is no candidate and no job", () => {
    const set = createCandidateSet(db, { project, name: "Run 1" });
    failJobInsertFrom(3); // metadata and thumbnail of the first work, the second one's metadata job does not
    expect(() =>
      createVersions(db, {
        kind: "candidates",
        setId: set.id,
        candidates: [main(png, "1.png"), main(png, "2.png")],
      }),
    ).toThrow(/Job kaputt/);
    expect(listCandidates(db, set.id, {}).items).toEqual([]);
    expect(jobs()).toEqual([]);
  });

  test("promoting queues the jobs of the new versions; if that fails, nothing is promoted", () => {
    const set = createCandidateSet(db, { project, name: "Run 1" });
    const { candidates } = createVersions(db, {
      kind: "candidates",
      setId: set.id,
      candidates: [main(png, "1.png"), main(txt, "2.txt")],
    });
    const ids = candidates.map((c) => c.id);
    db.delete(schema.jobs).run();

    failJobInsertFrom(2);
    expect(() =>
      promote(db, { userId: null }, set.id, { ids, target: { kind: "new-asset", name: "Hull" } }),
    ).toThrow(/Job kaputt/);
    expect(listCandidates(db, set.id, {}).items.map((c) => c.promoted)).toEqual([null, null]);
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Run 1"]);

    db.run(sql`DROP TRIGGER jobs_fail`);
    const result = promote(db, { userId: null }, set.id, {
      ids,
      target: { kind: "new-asset", name: "Hull" },
    });
    // The image has no copied thumbnails yet (the candidate's job never ran): it is caught up.
    expect(jobs()).toEqual([
      [JOB_TYPES.metadata, result.versions[0]?.id],
      [JOB_TYPES.thumbnail, result.versions[0]?.id],
      [JOB_TYPES.metadata, result.versions[1]?.id],
    ]);
  });
});

describe("fulfilUploadIntent", () => {
  const blob = { sha256: "d".repeat(64), size: 5, mime: "image/png" };
  /** Counts how often the file was stored (`StagedBlob.commit`). */
  let commits = 0;
  const upload = {
    ...blob,
    commit: () => {
      commits++;
    },
  };
  const allow = () => undefined;
  beforeEach(() => {
    commits = 0;
  });

  test("creates what the intent describes, with jobs; afterwards it is used", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const intent = createUploadIntent(db, {
      target: { kind: "asset", project: "moonbase", name: "Hull" },
      path: "hull.png",
      note: "erster Wurf",
      provenance: { seed: 1 },
      issuerKind: "session",
      issuedBy: bot.id,
      tokenId: null,
      sessionRef: "s",
    });
    const now = new Date();
    const created = fulfilUploadIntent(db, intent.id, upload, allow, now, now);
    if (created.kind !== "asset") throw new Error(created.kind);
    expect(created.asset.slug).toBe("hull");
    expect(created.version).toMatchObject({
      note: "erster Wurf",
      provenance: { seed: 1 },
      createdBy: bot.id,
      files: [{ path: "hull.png", sha256: upload.sha256, role: "main", mime: "image/png" }],
    });
    expect(getBlob(db, upload.sha256)).toEqual(blob);
    expect(commits).toBe(1);
    const used = getUploadIntent(db, intent.id);
    expect(used?.usedAt).toEqual(now);
    expect(jobs().map(([type]) => type)).toEqual([JOB_TYPES.metadata, JOB_TYPES.thumbnail]);
    // The intent remembers what was created (for `url_used`).
    expect(used && uploadIntentResult(db, used)).toEqual({
      kind: "version",
      versionId: created.version.id,
      assetId: created.asset.id,
      ref: "moonbase/hull",
      number: 1,
      projectId: project,
    });

    expect(() => fulfilUploadIntent(db, intent.id, upload, allow, new Date())).toThrow(
      expect.objectContaining({ code: "forbidden", reason: "url_used" }),
    );
    expect(commits).toBe(1);
  });

  test("if `authorize` refuses or creating fails, the intent stays unused and nothing is created", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const intent = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "anchor.png",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const deny = () => {
      throw new DomainError("forbidden", "no longer allowed");
    };
    expect(() => fulfilUploadIntent(db, intent.id, upload, deny, new Date())).toThrow(
      "no longer allowed",
    );
    const unused = getUploadIntent(db, intent.id);
    expect(unused?.usedAt).toBeNull();
    expect(unused && uploadIntentResult(db, unused)).toBeUndefined();
    expect(getBlob(db, upload.sha256)).toBeUndefined();

    // The slug has been taken in the meantime: 409, the intent stays for a new attempt.
    createAsset(db, { project, name: "Hull" });
    const taken = createUploadIntent(db, {
      target: { kind: "asset", project, name: "Hull", slug: "hull" },
      path: "hull.png",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    expect(() => fulfilUploadIntent(db, taken.id, upload, allow, new Date())).toThrow(
      /already taken/,
    );
    expect(getUploadIntent(db, taken.id)?.usedAt).toBeNull();
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);
    // In none of the cases did the file reach storage.
    expect(commits).toBe(0);

    // If storing the file fails, there is no version either.
    const broken = {
      ...blob,
      commit: () => {
        throw new Error("Disk full");
      },
    };
    expect(() => fulfilUploadIntent(db, intent.id, broken, allow, new Date())).toThrow("Disk full");
    expect(getUploadIntent(db, intent.id)?.usedAt).toBeNull();
    expect(getBlob(db, upload.sha256)).toBeUndefined();
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);

    // Afterwards it works.
    const created = fulfilUploadIntent(db, intent.id, upload, allow, new Date());
    expect(created.kind === "version" && created.version.number).toBe(1);
    expect(commits).toBe(1);
  });

  test("expired when the upload began → url_expired, nothing created; if it began before, it counts", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const intent = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "anchor.png",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const later = new Date(intent.expiresAt.getTime() + 60_000);
    expect(() => fulfilUploadIntent(db, intent.id, upload, allow, intent.expiresAt, later)).toThrow(
      expect.objectContaining({ code: "forbidden", reason: "url_expired" }),
    );
    expect(getUploadIntent(db, intent.id)?.usedAt).toBeNull();
    expect(commits).toBe(0);
    expect(listVersions(db, asset.id)).toEqual([]);

    const startedAt = new Date(intent.expiresAt.getTime() - 1);
    const created = fulfilUploadIntent(db, intent.id, upload, allow, startedAt, later);
    expect(created.kind === "version" && created.version.number).toBe(1);
    expect(getUploadIntent(db, intent.id)?.usedAt).toEqual(later);
  });

  test("target blob: only the blob, no version, no job, no audit row; afterwards used without a result", () => {
    const intent = createUploadIntent(db, {
      target: { kind: "blob" },
      path: "vorschau.glb",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const versionsBefore = db.select().from(schema.versions).all().length;
    const audit = {
      auth: "admin",
      actorId: null,
      tokenId: null,
      via: "presigned",
      requestId: null,
    } as const;
    const created = fulfilUploadIntent(db, intent.id, upload, allow, new Date(), new Date(), audit);
    expect(created).toEqual({ kind: "blob", blob });
    expect(getBlob(db, blob.sha256)).toEqual(blob);
    expect(commits).toBe(1);
    expect(db.select().from(schema.versions).all()).toHaveLength(versionsBefore);
    expect(jobs()).toEqual([]);
    expect(db.select().from(schema.auditEvents).all()).toEqual([]);
    const used = getUploadIntent(db, intent.id);
    expect(used?.usedAt).not.toBeNull();
    expect(used?.versionId).toBeNull();
    expect(used && uploadIntentResult(db, used)).toBeUndefined();
    expect(() => fulfilUploadIntent(db, intent.id, upload, allow, new Date())).toThrow(
      expect.objectContaining({ code: "forbidden", reason: "url_used" }),
    );
    expect(commits).toBe(1);
  });

  test("target blob: if `authorize` refuses, the intent stays unused and the blob unknown", () => {
    const intent = createUploadIntent(db, {
      target: { kind: "blob" },
      path: "vorschau.glb",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const deny = () => {
      throw new DomainError("forbidden", "no longer allowed");
    };
    expect(() => fulfilUploadIntent(db, intent.id, upload, deny, new Date())).toThrow(
      "no longer allowed",
    );
    expect(getUploadIntent(db, intent.id)?.usedAt).toBeNull();
    expect(getBlob(db, blob.sha256)).toBeUndefined();
    expect(commits).toBe(0);
  });

  test("candidate as target", () => {
    const set = createCandidateSet(db, { project, name: "Run", provenance: { tool: "comfyui" } });
    const intent = createUploadIntent(db, {
      target: { kind: "candidate", setId: set.id },
      path: "1.png",
      provenance: { seed: 7 },
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const created = fulfilUploadIntent(db, intent.id, upload, allow, new Date());
    if (created.kind !== "candidates") throw new Error(created.kind);
    expect(created.candidates.map((c) => [c.number, c.provenance])).toEqual([
      [1, { tool: "comfyui", seed: 7 }],
    ]);
    // Result as it is now: after the set moved, its new project and its new reference count.
    const other = createProject(db, { name: "Other" }).id;
    moveAsset(db, set.id, other);
    const used = getUploadIntent(db, intent.id);
    expect(used && uploadIntentResult(db, used)).toEqual({
      kind: "candidate",
      versionId: created.candidates[0]?.id,
      assetId: set.id,
      ref: `other/${set.slug}`,
      number: 1,
      projectId: other,
    });
  });
});
