// File types uniformly: MIME types with parameters, `.markdown` as text and metadata from the 3D preview, each via
// the API as with an uploader, with the background jobs.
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

// Own test timeout for the tests with sharp and workers: on slow runners image, thumbnails and jobs may need more than
// the default 5 s.
describe("file types", () => {
  test("PNG with `image/png; charset=binary`: type `image/png`, asset type image, thumbnails and metadata", {
    timeout: 20_000,
  }, async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(), "image/png; charset=binary");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Image",
      version: { files: [{ path: "image.png", sha256: sha, role: "main" }] },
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

  test('a blob from before the normalization gets its thumbnails with "Regenerate renditions"', {
    timeout: 20_000,
  }, async () => {
    const { api, upload, drain, db } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(), "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Image",
      version: { files: [{ path: "image.png", sha256: sha, role: "main" }] },
    });
    await drain();
    // This is how the type was in the database before the migration, and the thumbnails were missing.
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

  test("`README.markdown` as `application/octet-stream` is text", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload("# Hello\n", "application/octet-stream");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Readme",
      version: { files: [{ path: "README.markdown", sha256: sha, role: "main" }] },
    });
    expect(asset.type).toBe("text");
  });
});

describe("metadata from the 3D preview", () => {
  async function blendWithPreview() {
    const ctx = testApp();
    await ctx.api("POST", "/projects", { name: "P" });
    const blend = await ctx.upload("BLENDER-v400 placeholder", "application/x-blender");
    const preview = await ctx.upload(fixture("box.glb"), "model/gltf-binary");
    const { body: asset } = await ctx.api("POST", "/assets", {
      project: "p",
      name: "Ship",
      version: {
        files: [{ path: "ship.blend", sha256: blend, role: "main" }],
        renditions: [{ kind: "preview-glb", sha256: preview }],
      },
    });
    return { ...ctx, asset };
  }

  test("`.blend` with `preview-glb`: polycount and bounding box, `source` names the preview", async () => {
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

  test('"Regenerate renditions" queues thumbnail and metadata jobs and catches up on missing dimensions', async () => {
    const { api, drain, asset, db } = await blendWithPreview();
    await drain();
    // A version from before the preview evaluation: the job found nothing.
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
