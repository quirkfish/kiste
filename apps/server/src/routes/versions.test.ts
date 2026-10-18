import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const { body: asset } = await t.api("POST", "/assets", { project: "space-boys", name: "Anker" });
  return { ...t, asset };
}

describe("Versionen", () => {
  test("anlegen, auflisten, lesen; jede neue Version wird aktuell", async () => {
    const { api, upload, asset } = await setup();
    const png = await upload("v1", "image/png");
    const png2 = await upload("v2", "image/png");
    const tex = await upload("textur", "image/webp");

    const v1 = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "anker.png", sha256: png, role: "main" }],
      note: "erster Wurf",
      provenance: { tool: "comfyui", seed: 42 },
    });
    expect(v1.status).toBe(201);
    expect(v1.body).toMatchObject({
      number: 1,
      status: "draft",
      note: "erster Wurf",
      provenance: { seed: 42 },
    });
    expect(v1.body.files).toEqual([
      { path: "anker.png", sha256: png, role: "main", size: 2, mime: "image/png" },
    ]);

    const v2 = await api("POST", `/assets/${asset.id}/versions`, {
      files: [
        { path: "tex/a.webp", sha256: tex, role: "extra" },
        { path: "anker.png", sha256: png2, role: "main" },
      ],
    });
    expect(v2.body.number).toBe(2);
    expect(v2.body.files.map((f: { path: string }) => f.path)).toEqual(["anker.png", "tex/a.webp"]);

    const asset2 = await api("GET", `/assets/${asset.id}`);
    expect(asset2.body).toMatchObject({ currentVersion: 2, type: "image", status: "draft" });

    const list = await api("GET", `/assets/${asset.id}/versions`);
    expect(list.body.items.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.note).toBe("erster Wurf");
    expect((await api("GET", `/assets/${asset.id}/versions/9`)).status).toBe(404);
  });

  test("ältere Version wieder aktuell machen, Status und Notiz ändern", async () => {
    const { api, upload, asset } = await setup();
    const sha = await upload("x", "image/png");
    for (let i = 0; i < 2; i++) {
      await api("POST", `/assets/${asset.id}/versions`, {
        files: [{ path: "a.png", sha256: sha, role: "main" }],
      });
    }

    const current = await api("POST", `/assets/${asset.id}/versions/1/make-current`);
    expect(current.body.currentVersion).toBe(1);

    const patched = await api("PATCH", `/assets/${asset.id}/versions/1`, {
      status: "approved",
      note: "passt",
    });
    expect(patched.body).toMatchObject({ status: "approved", note: "passt" });
    expect((await api("GET", `/assets/${asset.id}`)).body.status).toBe("approved");

    // Dateien sind unveränderlich: unbekannte Felder werden ignoriert, Dateien bleiben.
    const ignored = await api("PATCH", `/assets/${asset.id}/versions/1`, { files: [] });
    expect(ignored.body.files).toHaveLength(1);
  });

  test("Version mit unbekanntem Blob → 422, ungültige Eingaben → 400/422", async () => {
    const { api, upload, asset } = await setup();
    const unknown = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.png", sha256: "f".repeat(64), role: "main" }],
    });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.code).toBe("invalid");

    const sha = await upload("x");
    const twoMain = await api("POST", `/assets/${asset.id}/versions`, {
      files: [
        { path: "a", sha256: sha, role: "main" },
        { path: "b", sha256: sha, role: "main" },
      ],
    });
    expect(twoMain.status).toBe(422);
    expect((await api("POST", `/assets/${asset.id}/versions`, { files: [] })).status).toBe(400);
    expect(
      (
        await api("POST", "/assets/nix/versions", {
          files: [{ path: "a", sha256: sha, role: "main" }],
        })
      ).status,
    ).toBe(404);
  });
});

describe("Kurzweg: Asset mit erster Version", () => {
  test("legt beides an; scheitert die Version, entsteht auch kein Asset", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload("glb", "model/gltf-binary");

    const created = await api("POST", "/assets", {
      project: "p",
      name: "Rumpf",
      version: {
        files: [{ path: "rumpf.glb", sha256: sha, role: "main" }],
        provenance: { tool: "blender" },
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ ref: "p/rumpf", type: "model", currentVersion: 1 });

    const failed = await api("POST", "/assets", {
      project: "p",
      name: "Kaputt",
      version: { files: [{ path: "x", sha256: "e".repeat(64), role: "main" }] },
    });
    expect(failed.status).toBe(422);
    expect((await api("GET", "/assets/by-ref?ref=p/kaputt")).status).toBe(404);
  });
});
