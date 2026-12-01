import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../../packages/core/test/fixtures/${name}`, import.meta.url)),
  );

describe("automatic metadata after creating a version (job)", () => {
  test("ComfyUI PNG and GLB are evaluated", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const png = await upload(fixture("comfyui.png"), "image/png");
    const glb = await upload(fixture("box.glb"), "model/gltf-binary");

    const { body: image } = await api("POST", "/assets", {
      project: "p",
      name: "Hull-Konzept",
      version: {
        files: [{ path: "konzept.png", sha256: png, role: "main" }],
        metadata: { stil: "lowpoly" },
      },
    });
    await drain();
    const v1 = await api("GET", `/assets/${image.id}/versions/1`);
    expect(v1.body.metadata).toMatchObject({
      stil: "lowpoly",
      auto: {
        image: { width: 64, height: 48 },
        generator: {
          tool: "comfyui",
          prompt: "lowpoly spaceship hull, orange paint, studio light",
        },
      },
    });

    const { body: modell } = await api("POST", "/assets", { project: "p", name: "Hull" });
    const v = await api("POST", `/assets/${modell.id}/versions`, {
      files: [{ path: "hull.glb", sha256: glb, role: "main" }],
    });
    expect(v.status).toBe(201);
    await drain();
    const v2 = await api("GET", `/assets/${modell.id}/versions/1`);
    expect(v2.body.metadata.auto.model).toMatchObject({
      triangles: 12,
      boundingBox: { size: [2, 1, 0.5] },
    });
  });

  test("damaged file: the version is created anyway, with a notice", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const broken = await upload(fixture("broken.png"), "image/png");
    const { body: asset } = await api("POST", "/assets", { project: "p", name: "Kaputt" });

    const v = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "broken.png", sha256: broken, role: "main" }],
    });
    expect(v.status).toBe(201);
    await drain();
    const after = await api("GET", `/assets/${asset.id}/versions/1`);
    expect(after.body.metadata.auto.warnings).toEqual([
      { code: "image_unreadable", params: { detail: expect.any(String) } },
    ]);
  });
});
