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
  test("creates the database under dataDir, with WAL and foreign keys", () => {
    expect(existsSync(join(dataDir, "kiste.db"))).toBe(true);
    expect(db.$client.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(db.$client.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  test("a second start applies no migration twice", () => {
    const count = (d: Db) =>
      d.$client.prepare("select count(*) as n from __drizzle_migrations").get() as { n: number };
    const first = count(db);
    db.$client.close();
    const again = openDb(dataDir);
    expect(first.n).toBeGreaterThan(0);
    expect(count(again)).toEqual(first);
  });
});

describe("Project → asset → version → files", () => {
  test("creates everything and counts versions up", () => {
    const project = createProject(db, { name: "Moonbase" });
    const asset = createAsset(db, {
      project: project.id,
      name: "Salvage Tug Hull",
      type: "model",
    });
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "model/gltf-binary" });
    registerBlob(db, { sha256: sha("b"), size: 20, mime: "image/png" });

    const v1 = createVersion(db, {
      assetId: asset.id,
      files: [{ path: "hull.glb", sha256: sha("a"), role: "main" }],
      provenance: { tool: "blender" },
    });
    const v2 = createVersion(db, {
      assetId: asset.id,
      note: "with texture",
      files: [
        { path: "hull.glb", sha256: sha("a"), role: "main" },
        { path: "textures/hull.png", sha256: sha("b"), role: "extra" },
      ],
    });

    expect(project.slug).toBe("moonbase");
    expect(asset.slug).toBe("salvage-tug-hull");
    expect([v1.number, v2.number]).toEqual([1, 2]);
    expect(v1.status).toBe("draft");

    const stored = db.select().from(schema.assets).get();
    expect(stored?.currentVersionId).toBe(v2.id);
    expect(db.select().from(schema.versionFiles).all()).toHaveLength(3);
    expect(db.select().from(schema.versions).all()[0]?.provenance).toEqual({ tool: "blender" });
  });

  test("the same blob is registered only once", () => {
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "image/png" });
    registerBlob(db, { sha256: sha("a"), size: 10, mime: "image/png" });
    expect(db.select().from(schema.blobs).all()).toHaveLength(1);
  });

  test("the MIME type is stored normalized: without parameters, lowercase, otherwise `application/octet-stream`", () => {
    const mimeOf = (c: string, mime: string | null | undefined) => {
      registerBlob(db, { sha256: sha(c), size: 1, mime });
      return getBlob(db, sha(c))?.mime;
    };
    expect(mimeOf("a", "image/png; charset=binary")).toBe("image/png");
    expect(mimeOf("b", " Image/SVG+XML;charset=UTF-8")).toBe("image/svg+xml");
    expect(mimeOf("c", "")).toBe("application/octet-stream");
    expect(mimeOf("d", undefined)).toBe("application/octet-stream");
    expect(mimeOf("e", "no mime")).toBe("application/octet-stream");
    // Whoever registered the blob first determines the type (as before), only normalized.
    expect(mimeOf("a", "text/plain")).toBe("image/png");
  });
});

describe("Creator of a version", () => {
  test("human and agent are recognizable; without a user the creator is empty", () => {
    const human = { id: "u-human", handle: "alex", name: "Alex", kind: "human" as const };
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

describe("Version list without auto.raw", () => {
  test("the list leaves out the raw PNG text chunks, the single version keeps them", () => {
    const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    const files = [{ path: "a.png", sha256: sha("a"), role: "main" as const }];
    const workflow = JSON.stringify({ nodes: "x".repeat(50_000) });
    const v1 = createVersion(db, { assetId: asset.id, files, metadata: { palette: "warm" } });
    setAutoMetadata(db, v1.id, {
      image: { width: 8, height: 8 },
      generator: { tool: "comfyui", prompt: "anchor" },
      raw: { prompt: "{}", workflow },
    });
    // Without `auto` and with an `auto` that is not an object (freely writable): stays as it is.
    createVersion(db, { assetId: asset.id, files });
    createVersion(db, { assetId: asset.id, files, metadata: { auto: "by hand" } });

    const [first, second, third] = listVersions(db, asset.id);
    expect(first?.metadata).toEqual({
      palette: "warm",
      auto: { image: { width: 8, height: 8 }, generator: { tool: "comfyui", prompt: "anchor" } },
    });
    expect(second?.metadata).toEqual({});
    expect(third?.metadata).toEqual({ auto: "by hand" });
    expect(JSON.stringify(listVersions(db, asset.id)).length).toBeLessThan(5_000);

    const full = getVersion(db, asset.id, 1).metadata.auto as { raw: { workflow: string } };
    expect(full.raw.workflow).toBe(workflow);
    // The data itself stays untouched.
    expect(
      db.select().from(schema.versions).all()[0]?.metadata.auto as { raw: unknown },
    ).toHaveProperty("raw");
  });
});

describe("Slugs", () => {
  test("are made unique per project or globally", () => {
    const a = createProject(db, { name: "Moonbase" });
    const b = createProject(db, { name: "Moonbase" });
    expect([a.slug, b.slug]).toEqual(["moonbase", "moonbase-2"]);

    const inA = createAsset(db, { project: a.id, name: "Anchor", type: "image" });
    const inB = createAsset(db, { project: b.id, name: "Anchor", type: "image" });
    const inA2 = createAsset(db, { project: a.id, name: "Anchor", type: "image" });
    expect([inA.slug, inB.slug, inA2.slug]).toEqual(["anchor", "anchor", "anchor-2"]);
  });

  test("explicit, taken slug → conflict", () => {
    createProject(db, { name: "A", slug: "moonbase" });
    expect(() => createProject(db, { name: "B", slug: "moonbase" })).toThrow(
      expect.objectContaining({ code: "conflict" }),
    );
  });

  describe("takenSlug: fail (agents, ADR 0020)", () => {
    const failing = (input: { name: string; slug?: string }) => {
      try {
        createProject(db, input, undefined, { takenSlug: "fail" });
      } catch (err) {
        return err;
      }
      throw new Error("createProject should have failed");
    };

    test("slug from the name or given, already taken → slug_taken with the existing project, nothing created", () => {
      const existing = createProject(db, { name: "Moonbase" });
      for (const input of [{ name: "Moonbase" }, { name: "Different", slug: "moonbase" }]) {
        const err = failing(input);
        expect(err).toBeInstanceOf(DomainError);
        expect(err).toMatchObject({
          code: "conflict",
          reason: "slug_taken",
          details: { project: { id: existing.id, slug: "moonbase", name: "Moonbase" } },
        });
        expect((err as Error).message).toContain("moonbase");
      }
      expect(db.select().from(schema.projects).all()).toHaveLength(1);
    });

    test("a slug equal to a project's ID names that project, as the reference would hit it", () => {
      const existing = createProject(db, { name: "A", slug: "a" });
      expect(failing({ name: "B", slug: existing.id })).toMatchObject({
        reason: "slug_taken",
        details: { project: { id: existing.id, slug: "a", name: "A" } },
      });
    });

    test("a free slug creates as without the option; an invalid given one stays invalid", () => {
      createProject(db, { name: "Moonbase" });
      const fresh = createProject(db, { name: "Moon Station" }, undefined, { takenSlug: "fail" });
      expect(fresh.slug).toBe("moon-station");
      const given = createProject(db, { name: "X", slug: "x-1" }, undefined, { takenSlug: "fail" });
      expect(given.slug).toBe("x-1");
      expect(failing({ name: "Y", slug: "Not Valid" })).toMatchObject({ code: "invalid" });
    });

    test("without the option (suffix) the appended counter stays", () => {
      createProject(db, { name: "Moonbase" });
      const suffixed = createProject(db, { name: "Moonbase" }, undefined, {
        takenSlug: "suffix",
      });
      expect(suffixed.slug).toBe("moonbase-2");
    });
  });
});

describe("invalid versions", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "image" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "image/png" });
    return asset;
  };

  test.each([
    ["unknown blob", [{ path: "a.png", sha256: sha("f"), role: "main" }]],
    ["no main file", [{ path: "a.png", sha256: sha("a"), role: "extra" }]],
    [
      "two main files",
      [
        { path: "a.png", sha256: sha("a"), role: "main" },
        { path: "b.png", sha256: sha("a"), role: "main" },
      ],
    ],
    ["path with ..", [{ path: "../a.png", sha256: sha("a"), role: "main" }]],
    ["absolute path", [{ path: "/a.png", sha256: sha("a"), role: "main" }]],
  ] as const)("%s → invalid, nothing stored", (_, files) => {
    const asset = setup();
    expect(() => createVersion(db, { assetId: asset.id, files: [...files] })).toThrow(DomainError);
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
  });

  test("unknown asset → not_found", () => {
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

  test("invalid on creation → invalid, nothing stored", () => {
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

  test("valid on creation stays as it came", () => {
    const asset = setup();
    createVersion(db, {
      assetId: asset.id,
      files,
      metadata: { spritesheet: { columns: 4, rows: 4 } },
    });
    expect(getVersion(db, asset.id, 1).metadata.spritesheet).toEqual({ columns: 4, rows: 4 });
  });

  test("`spritesheet` in the patch sets and removes only the grid; the other metadata and `auto` stay", () => {
    const asset = setup();
    const { id } = createVersion(db, { assetId: asset.id, files, metadata: { color: "red" } });
    setAutoMetadata(db, id, { width: 64, height: 64 });
    updateVersion(db, asset.id, 1, { spritesheet: { columns: 2, rows: 2, fps: 8 } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      color: "red",
      auto: { width: 64, height: 64 },
      spritesheet: { columns: 2, rows: 2, fps: 8 },
    });
    updateVersion(db, asset.id, 1, { spritesheet: null });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      color: "red",
      auto: { width: 64, height: 64 },
    });
  });

  test("invalid on change → invalid, nothing changed", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { color: "red" } });
    for (const patch of [
      { spritesheet: { columns: 0, rows: 2 } },
      { metadata: { spritesheet: { columns: 2, rows: 2, fps: 500 } } },
    ]) {
      expect(() => updateVersion(db, asset.id, 1, patch)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );
    }
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ color: "red" });
  });
});

describe("metadata.model (orientation and unit)", () => {
  const setup = () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.id, name: "A", type: "model" });
    registerBlob(db, { sha256: sha("a"), size: 1, mime: "model/obj" });
    return asset;
  };
  const files = [{ path: "mini.obj", sha256: sha("a"), role: "main" as const }];

  test("invalid on creation → invalid, nothing stored; valid stays as it came", () => {
    const asset = setup();
    expect(() =>
      createVersion(db, { assetId: asset.id, files, metadata: { model: { up: "x" } } }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
    createVersion(db, { assetId: asset.id, files, metadata: { model: { up: "z", unit: "mm" } } });
    expect(getVersion(db, asset.id, 1).metadata.model).toEqual({ up: "z", unit: "mm" });
  });

  test("`model` in the patch sets, changes and removes only `metadata.model`; the other metadata and `auto` stay", () => {
    const asset = setup();
    const { id } = createVersion(db, {
      assetId: asset.id,
      files,
      metadata: { color: "red", spritesheet: undefined },
    });
    setAutoMetadata(db, id, { model: { triangles: 12 } });
    updateVersion(db, asset.id, 1, { model: { up: "z", unit: "mm" } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      color: "red",
      auto: { model: { triangles: 12 } },
      model: { up: "z", unit: "mm" },
    });
    updateVersion(db, asset.id, 1, { model: { unit: "cm" } });
    expect(getVersion(db, asset.id, 1).metadata.model).toEqual({ unit: "cm" });
    updateVersion(db, asset.id, 1, { model: null });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      color: "red",
      auto: { model: { triangles: 12 } },
    });
  });

  test("invalid on change → invalid, nothing changed", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { color: "red" } });
    for (const patch of [{ model: { unit: "km" } }, { metadata: { model: "sdxl" } }] as Parameters<
      typeof updateVersion
    >[3][]) {
      expect(() => updateVersion(db, asset.id, 1, patch)).toThrow(
        expect.objectContaining({ code: "invalid" }),
      );
    }
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ color: "red" });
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

  test("valid on creation stays; duplicate name → invalid, nothing stored", () => {
    const asset = setup();
    expect(() =>
      createVersion(db, { assetId: asset.id, files, metadata: { checks: twice } }),
    ).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(db.select().from(schema.versions).all()).toHaveLength(0);
    const checks = [{ name: "tris", pass: true, value: 1840, rendition: "preview-glb" }];
    createVersion(db, { assetId: asset.id, files, metadata: { checks } });
    expect(getVersion(db, asset.id, 1).metadata.checks).toEqual(checks);
  });

  test("updateVersion: valid replaces, invalid → invalid, nothing changed", () => {
    const asset = setup();
    createVersion(db, { assetId: asset.id, files, metadata: { color: "red" } });
    expect(() => updateVersion(db, asset.id, 1, { metadata: { checks: twice } })).toThrow(
      expect.objectContaining({ code: "invalid" }),
    );
    expect(getVersion(db, asset.id, 1).metadata).toEqual({ color: "red" });
    updateVersion(db, asset.id, 1, { metadata: { checks: [{ name: "tris", pass: false }] } });
    expect(getVersion(db, asset.id, 1).metadata).toEqual({
      checks: [{ name: "tris", pass: false }],
    });
  });
});

describe("Asset type", () => {
  test("follows the main file until it is set explicitly", () => {
    const project = createProject(db, { name: "P" });
    const asset = createAsset(db, { project: project.slug, name: "Thing" });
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

describe("Asset type from the MIME type with parameters and the extension", () => {
  test("`image/png; charset=binary` counts as image, `README.markdown` as `application/octet-stream` as text", () => {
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
  test("pages stay stable even if assets are added meanwhile", () => {
    const project = createProject(db, { name: "P" });
    const before = Array.from({ length: 5 }, (_, i) =>
      createAsset(db, { project: project.id, name: `A${i}` }),
    );
    const page1 = listAssets(db, { limit: 2 });
    createAsset(db, { project: project.id, name: "new" });
    const page2 = listAssets(db, { limit: 2, cursor: page1.nextCursor });
    const page3 = listAssets(db, { limit: 2, cursor: page2.nextCursor });

    const seen = [...page1.items, ...page2.items, ...page3.items].map((a) => a.name);
    expect(seen).toEqual(["A4", "A3", "A2", "A1", "A0"]);
    expect(page3.nextCursor).toBeUndefined();
    expect(before).toHaveLength(5);
  });
});

describe("References and moving", () => {
  test("project/asset finds the asset; moving frees the slug", () => {
    const a = createProject(db, { name: "Moonbase" });
    const b = createProject(db, { name: "Archive" });
    const anchor = createAsset(db, { project: a.id, name: "Anchor" });
    createAsset(db, { project: b.id, name: "Anchor" });

    expect(getAssetByRef(db, "moonbase/anchor").id).toBe(anchor.id);
    expect(() => getAssetByRef(db, "moonbase/nothing")).toThrow(DomainError);
    expect(() => getAssetByRef(db, "broken")).toThrow(DomainError);

    const moved = moveAsset(db, anchor.id, "archive");
    expect(moved).toMatchObject({ projectSlug: "archive", slug: "anchor-2" });
  });
});
