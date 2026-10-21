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
  project = createProject(db, { name: "Space Boys" }).id;
  registerBlob(db, { sha256: png, size: 3, mime: "image/png" });
  registerBlob(db, { sha256: txt, size: 3, mime: "text/plain" });
});

const main = (sha256: string, path: string) => ({
  files: [{ path, sha256, role: "main" as const }],
});
/** Jobs je Version: Art und Version, in der Reihenfolge des Einreihens. */
const jobs = () =>
  db
    .select()
    .from(schema.jobs)
    .all()
    .map((j) => [j.type, j.ref]);

describe("createVersions", () => {
  test("neue Version eines Assets: wird aktuell, Metadaten- und Thumbnail-Job eingereiht", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const created = createVersions(db, {
      kind: "version",
      assetId: asset.id,
      version: main(png, "anker.png"),
    });
    expect(created.kind).toBe("version");
    expect(created.version.number).toBe(1);
    expect(getAsset(db, asset.id).currentVersion).toBe(1);
    expect(jobs()).toEqual([
      [JOB_TYPES.metadata, created.version.id],
      [JOB_TYPES.thumbnail, created.version.id],
    ]);
  });

  test("neues Asset mit erster Version; ohne Bild nur der Metadaten-Job", () => {
    const created = createVersions(db, {
      kind: "asset",
      asset: { project, name: "Notizen" },
      version: main(txt, "notizen.txt"),
    });
    expect([created.asset.projectSlug, created.asset.slug]).toEqual(["space-boys", "notizen"]);
    expect(created.asset.type).toBe("text");
    expect(created.version.assetId).toBe(created.asset.id);
    expect(jobs()).toEqual([[JOB_TYPES.metadata, created.version.id]]);
  });

  test("neues Asset mit Beschreibung und Tags: alles zusammen; ein ungültiger Tag legt weder Asset noch Version noch Job an", () => {
    const created = createVersions(db, {
      kind: "asset",
      asset: { project, name: "Notizen", description: "Ruhig", tags: ["Stil/Rost", "schiff"] },
      version: main(txt, "notizen.txt"),
    });
    expect(created.asset.tags).toEqual(["schiff", "stil/rost"]);
    expect(getAsset(db, created.asset.id)).toMatchObject({
      description: "Ruhig",
      tags: ["schiff", "stil/rost"],
    });
    const before = jobs();
    expect(() =>
      createVersions(db, {
        kind: "asset",
        asset: { project, name: "Kaputt", tags: ["gut", "kaputt?"] },
        version: main(txt, "kaputt.txt"),
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Notizen"]);
    expect(db.select().from(schema.versions).all()).toHaveLength(1);
    expect(jobs()).toEqual(before);
  });

  test("Kandidaten eines Sets mit Ersteller, Jobs je Kandidat", () => {
    const set = createCandidateSet(db, { project, name: "Lauf 1" });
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
    expect(created.candidates.map((c) => [c.number, c.mark, c.createdBy])).toEqual([
      [1, "none", bot.id],
      [2, "none", bot.id],
    ]);
    expect(jobs().map(([type]) => type)).toEqual([
      JOB_TYPES.metadata,
      JOB_TYPES.thumbnail,
      JOB_TYPES.metadata,
      JOB_TYPES.thumbnail,
    ]);
  });

  test("scheitert das Anlegen, gibt es weder Asset noch Version noch Job", () => {
    const unknown = "c".repeat(64);
    expect(() =>
      createVersions(db, {
        kind: "asset",
        asset: { project, name: "Kaputt" },
        version: main(unknown, "x.png"),
      }),
    ).toThrow(/Unbekannte Blobs/);
    const asset = createAsset(db, { project, name: "Anker" });
    expect(() =>
      createVersions(db, { kind: "version", assetId: asset.id, version: main(unknown, "x.png") }),
    ).toThrow(/Unbekannte Blobs/);
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Anker"]);
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);
  });
});

/** Lässt das Einreihen ab dem `n`-ten Job scheitern, wie ein Fehler mitten in der Transaktion. */
const failJobInsertFrom = (n: number) =>
  db.run(
    sql.raw(
      `CREATE TRIGGER jobs_fail BEFORE INSERT ON jobs WHEN (SELECT count(*) FROM jobs) >= ${n - 1} BEGIN SELECT RAISE(ABORT, 'Job kaputt'); END`,
    ),
  );

describe("Jobs in derselben Transaktion", () => {
  test("mehrere Kandidaten: scheitert der Job des zweiten, gibt es keinen Kandidaten und keinen Job", () => {
    const set = createCandidateSet(db, { project, name: "Lauf 1" });
    failJobInsertFrom(3); // Metadaten und Thumbnail des ersten gehen, der Metadaten-Job des zweiten nicht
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

  test("Übernehmen reiht die Jobs der neuen Versionen ein; scheitert das, ist nichts übernommen", () => {
    const set = createCandidateSet(db, { project, name: "Lauf 1" });
    const { candidates } = createVersions(db, {
      kind: "candidates",
      setId: set.id,
      candidates: [main(png, "1.png"), main(txt, "2.txt")],
    });
    const ids = candidates.map((c) => c.id);
    db.delete(schema.jobs).run();

    failJobInsertFrom(2);
    expect(() =>
      promote(db, { userId: null }, set.id, { ids, target: { kind: "new-asset", name: "Rumpf" } }),
    ).toThrow(/Job kaputt/);
    expect(listCandidates(db, set.id, {}).items.map((c) => c.promoted)).toEqual([null, null]);
    expect(
      db
        .select()
        .from(schema.assets)
        .all()
        .map((a) => a.name),
    ).toEqual(["Lauf 1"]);

    db.run(sql`DROP TRIGGER jobs_fail`);
    const result = promote(db, { userId: null }, set.id, {
      ids,
      target: { kind: "new-asset", name: "Rumpf" },
    });
    // Das Bild hat schon keine kopierten Thumbnails (der Job des Kandidaten lief nie): Er wird nachgeholt.
    expect(jobs()).toEqual([
      [JOB_TYPES.metadata, result.versions[0]?.id],
      [JOB_TYPES.thumbnail, result.versions[0]?.id],
      [JOB_TYPES.metadata, result.versions[1]?.id],
    ]);
  });
});

describe("fulfilUploadIntent", () => {
  const blob = { sha256: "d".repeat(64), size: 5, mime: "image/png" };
  /** Zählt, wie oft die Datei abgelegt wurde (`StagedBlob.commit`). */
  let commits = 0;
  const upload = {
    ...blob,
    commit: () => {
      commits++;
    },
  };
  const allow = () => {};
  beforeEach(() => {
    commits = 0;
  });

  test("legt an, was die Absicht beschreibt, mit Jobs; danach ist sie benutzt", () => {
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    const intent = createUploadIntent(db, {
      target: { kind: "asset", project: "space-boys", name: "Rumpf" },
      path: "rumpf.png",
      note: "erster Wurf",
      provenance: { seed: 1 },
      issuerKind: "session",
      issuedBy: bot.id,
      tokenId: null,
    });
    const now = new Date();
    const created = fulfilUploadIntent(db, intent.id, upload, allow, now, now);
    if (created.kind !== "asset") throw new Error(created.kind);
    expect(created.asset.slug).toBe("rumpf");
    expect(created.version).toMatchObject({
      note: "erster Wurf",
      provenance: { seed: 1 },
      createdBy: bot.id,
      files: [{ path: "rumpf.png", sha256: upload.sha256, role: "main", mime: "image/png" }],
    });
    expect(getBlob(db, upload.sha256)).toEqual(blob);
    expect(commits).toBe(1);
    const used = getUploadIntent(db, intent.id);
    expect(used?.usedAt).toEqual(now);
    expect(jobs().map(([type]) => type)).toEqual([JOB_TYPES.metadata, JOB_TYPES.thumbnail]);
    // Die Absicht merkt sich, was entstand (für `url_used`).
    expect(used && uploadIntentResult(db, used)).toEqual({
      kind: "version",
      versionId: created.version.id,
      assetId: created.asset.id,
      ref: "space-boys/rumpf",
      number: 1,
      projectId: project,
    });

    expect(() => fulfilUploadIntent(db, intent.id, upload, allow, new Date())).toThrow(
      expect.objectContaining({ code: "forbidden", reason: "url_used" }),
    );
    expect(commits).toBe(1);
  });

  test("lehnt `authorize` ab oder scheitert das Anlegen, bleibt die Absicht unbenutzt und nichts angelegt", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const intent = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "anker.png",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const deny = () => {
      throw new DomainError("forbidden", "nicht mehr erlaubt");
    };
    expect(() => fulfilUploadIntent(db, intent.id, upload, deny, new Date())).toThrow(
      "nicht mehr erlaubt",
    );
    const unused = getUploadIntent(db, intent.id);
    expect(unused?.usedAt).toBeNull();
    expect(unused && uploadIntentResult(db, unused)).toBeUndefined();
    expect(getBlob(db, upload.sha256)).toBeUndefined();

    // Der Slug ist inzwischen vergeben: 409, die Absicht bleibt für einen neuen Versuch.
    createAsset(db, { project, name: "Rumpf" });
    const taken = createUploadIntent(db, {
      target: { kind: "asset", project, name: "Rumpf", slug: "rumpf" },
      path: "rumpf.png",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    expect(() => fulfilUploadIntent(db, taken.id, upload, allow, new Date())).toThrow(
      /bereits vergeben/,
    );
    expect(getUploadIntent(db, taken.id)?.usedAt).toBeNull();
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);
    // In keinem der Fälle kam die Datei in den Speicher.
    expect(commits).toBe(0);

    // Scheitert das Ablegen der Datei, gibt es auch keine Version.
    const broken = {
      ...blob,
      commit: () => {
        throw new Error("Platte voll");
      },
    };
    expect(() => fulfilUploadIntent(db, intent.id, broken, allow, new Date())).toThrow(
      "Platte voll",
    );
    expect(getUploadIntent(db, intent.id)?.usedAt).toBeNull();
    expect(getBlob(db, upload.sha256)).toBeUndefined();
    expect(listVersions(db, asset.id)).toEqual([]);
    expect(jobs()).toEqual([]);

    // Danach geht es.
    const created = fulfilUploadIntent(db, intent.id, upload, allow, new Date());
    expect(created.kind === "version" && created.version.number).toBe(1);
    expect(commits).toBe(1);
  });

  test("abgelaufen, als der Upload begann → url_expired, nichts angelegt; begann er vorher, gilt sie", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const intent = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "anker.png",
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

  test("Ziel blob: nur der Blob, keine Version, kein Job, keine Audit-Zeile; danach benutzt ohne Ergebnis", () => {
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

  test("Ziel blob: lehnt `authorize` ab, bleibt die Absicht unbenutzt und der Blob unbekannt", () => {
    const intent = createUploadIntent(db, {
      target: { kind: "blob" },
      path: "vorschau.glb",
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
    });
    const deny = () => {
      throw new DomainError("forbidden", "nicht mehr erlaubt");
    };
    expect(() => fulfilUploadIntent(db, intent.id, upload, deny, new Date())).toThrow(
      "nicht mehr erlaubt",
    );
    expect(getUploadIntent(db, intent.id)?.usedAt).toBeNull();
    expect(getBlob(db, blob.sha256)).toBeUndefined();
    expect(commits).toBe(0);
  });

  test("Kandidat als Ziel", () => {
    const set = createCandidateSet(db, { project, name: "Lauf", provenance: { tool: "comfyui" } });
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
    // Ergebnis wie es jetzt ist: Nach dem Umzug des Sets zählen dessen neues Projekt und seine neue Referenz.
    const other = createProject(db, { name: "Andere" }).id;
    moveAsset(db, set.id, other);
    const used = getUploadIntent(db, intent.id);
    expect(used && uploadIntentResult(db, used)).toEqual({
      kind: "candidate",
      versionId: created.candidates[0]?.id,
      assetId: set.id,
      ref: `andere/${set.slug}`,
      number: 1,
      projectId: other,
    });
  });
});
