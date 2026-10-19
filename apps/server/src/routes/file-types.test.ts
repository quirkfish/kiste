// Dateitypen einheitlich (#71): MIME-Typen mit Parametern, `.markdown` als Text und Metadaten aus der 3D-Vorschau,
// jeweils über die API wie bei einem Uploader, mit den Hintergrund-Jobs.
import { readFileSync } from "node:fs";
import { schema } from "@kiste/core/db";
import { JOB_TYPES } from "@kiste/core/jobs";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../../packages/core/test/fixtures/${name}`, import.meta.url)),
  );

const png = async () =>
  new Uint8Array(
    await sharp({ create: { width: 400, height: 300, channels: 3, background: "#08f" } })
      .png()
      .toBuffer(),
  );

// Eigenes Test-Timeout für die Tests mit sharp und Worker: Auf dem langsamen NAS-Runner brauchen Bild, Thumbnails und Jobs
// womöglich mehr als die 5 s des Standards.
describe("Dateitypen", () => {
  test("PNG mit `image/png; charset=binary`: Typ `image/png`, Asset-Typ Bild, Thumbnails und Metadaten", {
    timeout: 20_000,
  }, async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(), "image/png; charset=binary");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Bild",
      version: { files: [{ path: "bild.png", sha256: sha, role: "main" }] },
    });
    await drain();

    const version = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(version.files[0].mime).toBe("image/png");
    expect(version.metadata.auto.image).toMatchObject({ width: 400, height: 300 });
    expect((await api("GET", `/assets/${asset.id}`)).body.type).toBe("image");
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.status).toBe("done");
    expect(renditions.items.map((r: { kind: string }) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
  });

  test("ein Blob aus der Zeit vor der Normalisierung bekommt seine Thumbnails mit „Renditions neu erzeugen“", {
    timeout: 20_000,
  }, async () => {
    const { api, upload, drain, db } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(), "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Bild",
      version: { files: [{ path: "bild.png", sha256: sha, role: "main" }] },
    });
    await drain();
    // So stand der Typ vor der Migration in der Datenbank, und die Thumbnails fehlten.
    db.update(schema.blobs).set({ mime: "image/png; charset=binary" }).run();
    db.delete(schema.renditions).run();

    const regenerated = await api("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`);
    expect(regenerated.status).toBe(202);
    await drain();
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.items.map((r: { kind: string }) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
  });

  test("`README.markdown` als `application/octet-stream` ist ein Text", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload("# Hallo\n", "application/octet-stream");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Readme",
      version: { files: [{ path: "README.markdown", sha256: sha, role: "main" }] },
    });
    expect(asset.type).toBe("text");
  });
});

describe("Metadaten aus der 3D-Vorschau", () => {
  async function blendWithPreview() {
    const ctx = testApp();
    await ctx.api("POST", "/projects", { name: "P" });
    const blend = await ctx.upload("BLENDER-v400 placeholder", "application/x-blender");
    const preview = await ctx.upload(fixture("box.glb"), "model/gltf-binary");
    const { body: asset } = await ctx.api("POST", "/assets", {
      project: "p",
      name: "Schiff",
      version: {
        files: [{ path: "schiff.blend", sha256: blend, role: "main" }],
        renditions: [{ kind: "preview-glb", sha256: preview }],
      },
    });
    return { ...ctx, asset };
  }

  test("`.blend` mit `preview-glb`: Polycount und Bounding Box, `source` nennt die Vorschau", async () => {
    const { api, drain, asset } = await blendWithPreview();
    await drain();
    const version = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(version.metadata.auto.model).toMatchObject({
      triangles: 12,
      boundingBox: { size: [2, 1, 0.5] },
      source: "preview-glb",
    });
    expect(version.metadata.auto.warnings).toBeUndefined();
  });

  test("„Renditions neu erzeugen“ reiht Thumbnail- und Metadaten-Job ein und holt fehlende Maße nach", async () => {
    const { api, drain, asset, db } = await blendWithPreview();
    await drain();
    // Eine Version von vor der Vorschau-Auswertung: Der Job fand nichts.
    db.update(schema.versions).set({ metadata: {} }).run();
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.metadata).toEqual({});

    const regenerated = await api("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`);
    expect(regenerated.status).toBe(202);
    const pending = db
      .select()
      .from(schema.jobs)
      .all()
      .filter((job) => job.status === "pending")
      .map((job) => job.type);
    expect(pending.sort()).toEqual([JOB_TYPES.metadata, JOB_TYPES.thumbnail].sort());

    await drain();
    const version = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(version.metadata.auto.model).toMatchObject({ triangles: 12, source: "preview-glb" });
  });
});
