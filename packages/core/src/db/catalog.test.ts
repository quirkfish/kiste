import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { DomainError } from "../index.ts";
import {
  createAsset,
  createProject,
  createVersion,
  type Db,
  openDb,
  registerBlob,
  schema,
} from "./index.ts";

const sha = (c: string) => c.repeat(64);

let dataDir: string;
let db: Db;

beforeEach(() => {
  dataDir = join(mkdtempSync(join(tmpdir(), "kiste-db-")), "data");
  db = openDb(dataDir);
});

describe("openDb", () => {
  test("legt die Datenbank unter dataDir an, mit WAL und Foreign Keys", () => {
    expect(existsSync(join(dataDir, "kiste.db"))).toBe(true);
    expect(db.$client.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  test("zweiter Start wendet keine Migration doppelt an", () => {
    const count = (d: Db) =>
      d.$client.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number };
    const first = count(db);
    db.$client.close();
    const again = openDb(dataDir);
    expect(first.n).toBeGreaterThan(0);
    expect(count(again)).toEqual(first);
  });
});

describe("Projekt → Asset → Version → Dateien", () => {
  test("legt alles an und zählt Versionen hoch", () => {
    const project = createProject(db, { name: "Space Boys" });
    const asset = createAsset(db, {
      projectId: project.id,
      name: "Bergeschlepper Rumpf",
      type: "model",
    });
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "model/gltf-binary" });
    registerBlob(db, { sha256: sha("b"), size: 20, mime: "image/png" });

    const v1 = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "rumpf.glb", sha256: sha("a"), role: "main" }],
      provenance: { tool: "blender" },
    });
    const v2 = createVersion(db, {
      assetId: asset.id,
      note: "mit Textur",
      files: [
        { path: "rumpf.glb", sha256: sha("a"), role: "main" },
        { path: "textures/hull.png", sha256: sha("b"), role: "extra" },
      ],
    });

    expect(project.slug).toBe("space-boys");
    expect(asset.slug).toBe("bergeschlepper-rumpf");
    expect([v1.number, v2.number]).toEqual([1, 2]);
    expect(v1.status).toBe("draft");

    const stored = db.select().from(schema.assets).get();
    expect(stored?.currentVersionId).toBe(v2.id);
    expect(db.select().from(schema.versionFiles).all()).toHaveLength(3);
    expect(db.select().from(schema.versions).all()[0]?.provenance).toEqual({ tool: "blender" });
  });

  test("gleicher Blob wird nur einmal registriert", () => {
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "image/png" });
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "image/png" });
    expect(db.select().from(schema.blobs).all()).toHaveLength(1);
  });
});

describe("Slugs", () => {
  test("werden pro Projekt bzw. global eindeutig gemacht", () => {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Space Boys" });
    expect([a.slug, b.slug]).toEqual(["space-boys", "space-boys-2"]);

    const inA = createAsset(db, { projectId: a.id, name: "Anker", type: "image" });
    const inB = createAsset(db, { projectId: b.id, name: "Anker", type: "image" });
    const inA2 = createAsset(db, { projectId: a.id, name: "Anker", type: "image" });
    expect([inA.slug, inB.slug, inA2.slug]).toEqual(["anker", "anker", "anker-2"]);
  });

  test("expliziter, vergebener Slug → conflict", () => {
    createProject(db, { name: "A", slug: "space-boys" });
    expect(() => createProject(db, { name: "B", slug: "space-boys" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });
});

describe("ungültige Versionen", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { projectId: project.id, name: "A", type: "image" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    return asset;
  };

  test.each([
    ["unbekannter Blob", [{ path: "a.png", sha256: sha("f"), role: "main" }]],
    ["keine Hauptdatei", [{ path: "a.png", sha256: sha("a"), role: "extra" }]],
    [
      "zwei Hauptdateien",
      [
        { path: "a.png", sha256: sha("a"), role: "main" },
        { path: "b.png", sha256: sha("a"), role: "main" },
      ],
    ],
    ["Pfad mit ..", [{ path: "../a.png", sha256: sha("a"), role: "main" }]],
    ["absoluter Pfad", [{ path: "/a.png", sha256: sha("a"), role: "main" }]],
  ] as const)("%s → invalid, nichts gespeichert", (_, files) => {
    const asset = setup();
    expect(() => createVersion(db, { assetId: asset.id, files: [...files] })).toThrow(DomainError);
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
  });

  test("unbekanntes Asset → not_found", () => {
    expect(() =>
      createVersion(db, {
        assetId: "nope",
        files: [{ path: "a", sha256: sha("a"), role: "main" }],
      }),
    ).toThrow(expect.objectContaining({ code: "not_found" }));
  });
});
