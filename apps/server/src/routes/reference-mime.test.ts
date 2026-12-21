// #31: the type of a file is what its own uploader declared, not what whoever uploaded the same bytes first declared.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const png = readFileSync(
  new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);

describe("MIME type per file reference", () => {
  test("the same bytes with two types in two projects: each project sees its own", async () => {
    const { api, upload, app, drain } = testApp();
    await api("POST", "/projects", { name: "First" });
    await api("POST", "/projects", { name: "Second" });
    // The first project uploads the bytes without a usable type; the blob keeps that type.
    const sha = await upload(png, "application/octet-stream");
    const first = (
      await api("POST", "/assets", {
        project: "first",
        name: "Pack",
        version: { files: [{ path: "pack.png", sha256: sha, role: "main" }] },
      })
    ).body;
    // The second one uploads the same bytes as PNG and declares the type on its version.
    expect(await upload(png, "image/png")).toBe(sha);
    const second = (
      await api("POST", "/assets", {
        project: "second",
        name: "Pack",
        version: { files: [{ path: "pack.png", sha256: sha, role: "main", mime: "Image/PNG" }] },
      })
    ).body;
    await drain();

    const file = async (id: string) =>
      (await api("GET", `/assets/${id}/versions/1`)).body.files[0].mime;
    expect(await file(first.id)).toBe("application/octet-stream");
    expect(await file(second.id)).toBe("image/png");
    expect((await api("GET", `/assets/${first.id}`)).body.type).not.toBe("image");
    expect((await api("GET", `/assets/${second.id}`)).body.type).toBe("image");

    const served = async (id: string) =>
      (
        await app.request(`/api/v1/assets/${id}/versions/1/files/pack.png`, {
          headers: { Authorization: `Bearer ${TEST_TOKEN}` },
        })
      ).headers.get("content-type");
    expect(await served(first.id)).toBe("application/octet-stream");
    expect(await served(second.id)).toBe("image/png");

    // Thumbnails only for the project that declared an image.
    const kinds = async (id: string) =>
      (await api("GET", `/assets/${id}/versions/1/renditions`)).body.items.map(
        (r: { kind: string }) => r.kind,
      );
    expect(await kinds(first.id)).not.toContain("thumb-256");
    expect(await kinds(second.id)).toContain("thumb-256");
  });

  test("a supplied rendition keeps the type declared for it", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const main = await upload("glb", "model/gltf-binary");
    const preview = await upload("preview bytes", "application/octet-stream");
    const asset = (
      await api("POST", "/assets", {
        project: "p",
        name: "Hull",
        version: {
          files: [{ path: "hull.glb", sha256: main, role: "main" }],
          renditions: [{ kind: "preview-a", sha256: preview, mime: "model/gltf-binary" }],
        },
      })
    ).body;
    const added = await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
      kind: "preview-b",
      sha256: preview,
      mime: "image/webp",
    });
    expect(added.status).toBe(201);
    const list = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body.items;
    const mime = (kind: string) => list.find((r: { kind: string }) => r.kind === kind)?.mime;
    expect(mime("preview-a")).toBe("model/gltf-binary");
    expect(mime("preview-b")).toBe("image/webp");
  });
});
