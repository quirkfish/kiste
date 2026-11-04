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
  getAsset,
  getAssetByRef,
  getBlob,
  getVersion,
  listAssets,
  listVersions,
  moveAsset,
  openDb,
  registerBlob,
  schema,
  setAutoMetadata,
  updateAsset,
  updateVersion,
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
      project: project.id,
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

  test("der MIME-Typ wird normalisiert gespeichert: ohne Parameter, klein geschrieben, sonst `application/octet-stream`", () => {
    const mimeOf = (c: string, mime: string | null | undefined) => {
      registerBlob(db, { sha256: sha(c), size: 1, mime });
      return getBlob(db, sha(c))?.mime;
    };
    expect(mimeOf("a", "image/png; charset=binary")).toBe("image/png");
    expect(mimeOf("b", " Image/SVG+XML;charset=UTF-8")).toBe("image/svg+xml");
    expect(mimeOf("c", "")).toBe("application/octet-stream");
    expect(mimeOf("d", undefined)).toBe("application/octet-stream");
    expect(mimeOf("e", "kein mime")).toBe("application/octet-stream");
    // Wer den Blob zuerst registrierte, bestimmt den Typ (wie bisher), nur eben normalisiert.
    expect(mimeOf("a", "text/plain")).toBe("image/png");
  });
});

describe("Ersteller einer Version", () => {
  test("Mensch und Agent sind erkennbar; ohne Benutzer ist der Ersteller leer", () => {
    const human = { id: "u-human", handle: "rainer", name: "Rainer", kind: "human" as const };
    const agent = { id: "u-agent", handle: "comfy-bot", name: "ComfyUI", kind: "agent" as const };
    db.insert(schema.users).values([human, agent]).run();
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: sha("a"), role: "main" as const }];
    createVersion(db, { assetId: asset.id, files, createdBy: human.id });
    createVersion(db, { assetId: asset.id, files, createdBy: agent.id });
    createVersion(db, { assetId: asset.id, files });

    expect(listVersions(db, asset.id).map((v) => v.creator)).toEqual([human, agent, null]);
    expect(getVersion(db, asset.id, 2).creator).toEqual(agent);
    expect(getVersion(db, asset.id, 3).creator).toBeNull();
  });
});

describe("Versionsliste ohne auto.raw", () => {
  test("die Liste lässt die rohen PNG-Textchunks weg, die einzelne Version behält sie", () => {
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: sha("a"), role: "main" as const }];
    const workflow = JSON.stringify({ nodes: "x".repeat(50_000) });
    const v1 = createVersion(db, { assetId: asset.id, files, metadata: { palette: "warm" } });
    setAutoMetadata(db, v1.id, {
      image: { width: 8, height: 8 },
      generator: { tool: "comfyui", prompt: "anker" },
      raw: { prompt: "{}", workflow },
    });
    // Ohne `auto` und mit einem `auto`, das kein Objekt ist (frei befüllbar): bleibt, wie es ist.
    createVersion(db, { assetId: asset.id, files });
    createVersion(db, { assetId: asset.id, files, metadata: { auto: "von Hand" } });

    const [first, second, third] = listVersions(db, asset.id);
    expect(first?.metadata).toEqual({
      palette: "warm",
      auto: { image: { width: 8, height: 8 }, generator: { tool: "comfyui", prompt: "anker" } },
    });
    expect(second?.metadata).toEqual({});
    expect(third?.metadata).toEqual({ auto: "von Hand" });
    expect(JSON.stringify(listVersions(db, asset.id)).length).toBeLessThan(5_000);

    const full = getVersion(db, asset.id, 1).metadata.auto as { raw: { workflow: string } };
    expect(full.raw.workflow).toBe(workflow);
    // Die Daten selbst bleiben unberührt.
    expect(
      db.select().from(schema.versions).all()[0]?.metadata.auto as { raw: unknown },
    ).toHaveProperty("raw");
  });
});

describe("Slugs", () => {
  test("werden pro Projekt bzw. global eindeutig gemacht", () => {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Space Boys" });
    expect([a.slug, b.slug]).toEqual(["space-boys", "space-boys-2"]);

    const inA = createAsset(db, { project: a.id, name: "Anker", type: "image" });
    const inB = createAsset(db, { project: b.id, name: "Anker", type: "image" });
    const inA2 = createAsset(db, { project: a.id, name: "Anker", type: "image" });
    expect([inA.slug, inB.slug, inA2.slug]).toEqual(["anker", "anker", "anker-2"]);
  });

  test("expliziter, vergebener Slug → conflict", () => {
    createProject(db, { name: "A", slug: "space-boys" });
    expect(() => createProject(db, { name: "B", slug: "space-boys" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });

  describe("takenSlug: fail (Agenten, ADR 0020)", () => {
    const failing = (input: { name: string; slug?: string }) => {
      try {
        createProject(db, input, undefined, { takenSlug: "fail" });
      } catch (err) {
        return err;
      }
      throw new Error("createProject hätte scheitern müssen");
    };

    test("Slug aus dem Namen oder angegeben, schon vergeben → slug_taken mit dem vorhandenen Projekt, nichts angelegt", () => {
      const existing = createProject(db, { name: "Space Boys" });
      for (const input of [{ name: "Space Boys" }, { name: "Anders", slug: "space-boys" }]) {
        const err = failing(input);
        expect(err).toBeInstanceOf(DomainError);
        expect(err).toMatchObject({
          code: "conflict",
          reason: "slug_taken",
          details: { project: { id: existing.id, slug: "space-boys", name: "Space Boys" } },
        });
        expect((err as Error).message).toContain("space-boys");
      }
      expect(db.select().from(schema.projects).all()).toHaveLength(1);
    });

    test("ein Slug gleich der ID eines Projekts nennt dieses Projekt, wie es die Referenz träfe", () => {
      const existing = createProject(db, { name: "A", slug: "a" });
      expect(failing({ name: "B", slug: existing.id })).toMatchObject({
        reason: "slug_taken",
        details: { project: { id: existing.id, slug: "a", name: "A" } },
      });
    });

    test("ein freier Slug legt an, wie ohne Option; ein ungültiger angegebener bleibt invalid", () => {
      createProject(db, { name: "Space Boys" });
      const fresh = createProject(db, { name: "Moon Base" }, undefined, { takenSlug: "fail" });
      expect(fresh.slug).toBe("moon-base");
      const given = createProject(db, { name: "X", slug: "x-1" }, undefined, { takenSlug: "fail" });
      expect(given.slug).toBe("x-1");
      expect(failing({ name: "Y", slug: "Nicht Gültig" })).toMatchObject({ code: "invalid" });
    });

    test("ohne Option (suffix) bleibt es beim angehängten Zähler", () => {
      createProject(db, { name: "Space Boys" });
      const suffixed = createProject(db, { name: "Space Boys" }, undefined, {
        takenSlug: "suffix",
      });
      expect(suffixed.slug).toBe("space-boys-2");
    });
  });
});

describe("ungültige Versionen", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "image" });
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

describe("metadata.spritesheet", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "image" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    return asset;
  };
  const files = [{ path: "a.png", sha256: sha("a"), role: "main" as const }];

  test("ungültig beim Anlegen → invalid, nichts gespeichert", () => {
    const asset = setup();
    expect(() =>
      createVersion(db, {
        assetId: asset.id,
        files,
        metadata: { spritesheet: { columns: 4, rows: 4, frames: 17 } },
      }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
  });

  test("gültig beim Anlegen bleibt, wie es kam", () => {
    const asset = setup();
    createVersion(db, {
      assetId: asset.id,
      files,
      metadata: { spritesheet: { columns: 4, rows: 4 } },
    });
    expect(getVersion(db, asset.id, 1).metadata.spritesheet).toEqual({ columns: 4, rows: 4 });
  });

  test("`spritesheet` im Patch setzt und entfernt nur das Raster; die übrigen Metadaten und `auto` bleiben", () => {
    const asset = setup();
    const { id } = createVersion(db, { assetId: asset.id, files, metadata: { farbe: "rot" } });
    setAutoMetadata(db, id, { width: 64, height: 64 });
    updateVersion(db, asset.id, 1, { spritesheet: { columns: 2, rows: 2, fps: 8 } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      farbe: "rot",
      auto: { width: 64, height: 64 },
      spritesheet: { columns: 2, rows: 2, fps: 8 },
    });
    updateVersion(db, asset.id, 1, { spritesheet: null });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      farbe: "rot",
      auto: { width: 64, height: 64 },
    });
  });

  test("ungültig beim Ändern → invalid, nichts geändert", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { farbe: "rot" } });
    for (const patch of [
      { spritesheet: { columns: 0, rows: 2 } },
      { metadata: { spritesheet: { columns: 2, rows: 2, fps: 500 } } },
    ]) {
      expect(() => updateVersion(db, asset.id, 1, patch)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );
    }
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ farbe: "rot" });
  });
});

describe("metadata.model (Ausrichtung und Einheit, #286)", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "model" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "model/obj" });
    return asset;
  };
  const files = [{ path: "mini.obj", sha256: sha("a"), role: "main" as const }];

  test("ungültig beim Anlegen → invalid, nichts gespeichert; gültig bleibt, wie es kam", () => {
    const asset = setup();
    expect(() =>
      createVersion(db, { assetId: asset.id, files, metadata: { model: { up: "x" } } }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
    createVersion(db, { assetId: asset.id, files, metadata: { model: { up: "z", unit: "mm" } } });
    expect(getVersion(db, asset.id, 1).metadata.model).toEqual({ up: "z", unit: "mm" });
  });

  test("`model` im Patch setzt, ändert und entfernt nur `metadata.model`; die übrigen Metadaten und `auto` bleiben", () => {
    const asset = setup();
    const { id } = createVersion(db, {
      assetId: asset.id,
      files,
      metadata: { farbe: "rot", spritesheet: undefined },
    });
    setAutoMetadata(db, id, { model: { triangles: 12 } });
    updateVersion(db, asset.id, 1, { model: { up: "z", unit: "mm" } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      farbe: "rot",
      auto: { model: { triangles: 12 } },
      model: { up: "z", unit: "mm" },
    });
    updateVersion(db, asset.id, 1, { model: { unit: "cm" } });
    expect(getVersion(db, asset.id, 1).metadata.model).toEqual({ unit: "cm" });
    updateVersion(db, asset.id, 1, { model: null });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      farbe: "rot",
      auto: { model: { triangles: 12 } },
    });
  });

  test("ungültig beim Ändern → invalid, nichts geändert", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { farbe: "rot" } });
    for (const patch of [{ model: { unit: "km" } }, { metadata: { model: "sdxl" } }] as Parameters<
      typeof updateVersion
    >[3][]) {
      expect(() => updateVersion(db, asset.id, 1, patch)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );
    }
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ farbe: "rot" });
  });
});

describe("metadata.checks", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "image" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    return asset;
  };
  const files = [{ path: "a.png", sha256: sha("a"), role: "main" as const }];
  const twice = [
    { name: "tris", pass: true },
    { name: "tris", pass: false },
  ];

  test("gültig beim Anlegen bleibt; Doppelname → invalid, nichts gespeichert", () => {
    const asset = setup();
    expect(() =>
      createVersion(db, { assetId: asset.id, files, metadata: { checks: twice } }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
    const checks = [{ name: "tris", pass: true, value: 1840, rendition: "preview-glb" }];
    createVersion(db, { assetId: asset.id, files, metadata: { checks } });
    expect(getVersion(db, asset.id, 1).metadata.checks).toEqual(checks);
  });

  test("updateVersion: gültig ersetzt, ungültig → invalid, nichts geändert", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { farbe: "rot" } });
    expect(() => updateVersion(db, asset.id, 1, { metadata: { checks: twice } })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ farbe: "rot" });
    updateVersion(db, asset.id, 1, { metadata: { checks: [{ name: "tris", pass: false }] } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      checks: [{ name: "tris", pass: false }],
    });
  });
});

describe("Asset-Typ", () => {
  test("folgt der Hauptdatei, bis er ausdrücklich gesetzt wird", () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.slug, name: "Ding" });
    expect(asset.type).toBe("other");
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    registerBlob(db, { sha256: sha("b"), size: 1, mime: "application/octet-stream" });

    createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.png", sha256: sha("a"), role: "main" }],
    });
    expect(getAsset(db, asset.id).type).toBe("image");
    createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.glb", sha256: sha("b"), role: "main" }],
    });
    expect(getAsset(db, asset.id).type).toBe("model");

    updateAsset(db, asset.id, { type: "text" });
    createVersion(db, {
      assetId: asset.id,
      files: [{ path: "a.png", sha256: sha("a"), role: "main" }],
    });
    expect(getAsset(db, asset.id)).toMatchObject({
      type: "text",
      currentVersion: 3,
      status: "draft",
    });
  });
});

describe("Asset-Typ aus dem MIME-Typ mit Parametern und der Endung", () => {
  test("`image/png; charset=binary` gilt als Bild, `README.markdown` als `application/octet-stream` als Text", () => {
    const project = createProject(db, { name: "P" });
    const typeOf = (path: string, mime: string, c: string) => {
      registerBlob(db, { sha256: sha(c), size: 1, mime });
      const asset = createAsset(db, { project: project.slug, name: path });
      createVersion(db, {
        assetId: asset.id,
        files: [{ path, sha256: sha(c), role: "main" }],
      });
      return getAsset(db, asset.id).type;
    };
    expect(typeOf("a.png", "image/png; charset=binary", "a")).toBe("image");
    expect(typeOf("README.markdown", "application/octet-stream", "b")).toBe("text");
    expect(typeOf("data.bin", "Application/JSON; charset=utf-8", "c")).toBe("text");
  });
});

describe("listAssets", () => {
  test("Seiten bleiben stabil, auch wenn währenddessen Assets dazukommen", () => {
    const project = createProject(db, { name: "P" });
    const before = Array.from({ length: 5 }, (_, i) =>
      createAsset(db, { project: project.id, name: `A${i}` }),
    );
    const page1 = listAssets(db, { limit: 2 });
    createAsset(db, { project: project.id, name: "neu" });
    const page2 = listAssets(db, { limit: 2, cursor: page1.nextCursor });
    const page3 = listAssets(db, { limit: 2, cursor: page2.nextCursor });

    const seen = [...page1.items, ...page2.items, ...page3.items].map((a) => a.name);
    expect(seen).toEqual(["A4", "A3", "A2", "A1", "A0"]);
    expect(page3.nextCursor).toBeUndefined();
    expect(before).toHaveLength(5);
  });
});

describe("Referenzen und Verschieben", () => {
  test("projekt/asset findet das Asset; Verschieben macht den Slug frei", () => {
    const a = createProject(db, { name: "Space Boys" });
    const b = createProject(db, { name: "Archiv" });
    const anker = createAsset(db, { project: a.id, name: "Anker" });
    createAsset(db, { project: b.id, name: "Anker" });

    expect(getAssetByRef(db, "space-boys/anker").id).toBe(anker.id);
    expect(() => getAssetByRef(db, "space-boys/nix")).toThrow(DomainError);
    expect(() => getAssetByRef(db, "kaputt")).toThrow(DomainError);

    const moved = moveAsset(db, anker.id, "archiv");
    expect(moved).toMatchObject({ projectSlug: "archiv", slug: "anker-2" });
  });
});
