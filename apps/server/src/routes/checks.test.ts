// Selbstprüfung (`metadata.checks`): Prüfen beim Anlegen (Version, Kandidat, Upload-Absicht) und beim Ändern über
// `PATCH …/versions/{n}`; ungültig oder Doppelname → 422 `invalid`, nichts entsteht oder ändert sich.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

const CHECKS = [
  { name: "triangles", pass: true, value: 1840, detail: "≤ 2000", rendition: "preview-glb" },
  { name: "scale", pass: false, value: "0.8 m" },
];
const TWICE = [
  { name: "triangles", pass: true },
  { name: "triangles", pass: false },
];

/** Projekt, ein Asset mit Version 1 (Metadaten `farbe`) und ein leeres Kandidaten-Set. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  const asset = (await t.api("POST", "/assets", { project: "space-boys", name: "Geschütz" })).body;
  const sha256 = await t.upload("model", "image/png");
  const files = [{ path: "model.png", sha256, role: "main" }];
  expect(
    (await t.api("POST", `/assets/${asset.id}/versions`, { files, metadata: { farbe: "rot" } }))
      .status,
  ).toBe(201);
  const set = (await t.api("POST", "/projects/space-boys/candidate-sets", { name: "Lauf" })).body;
  return { ...t, asset, set, files };
}

describe("metadata.checks beim Anlegen", () => {
  test("gültig an Version, Kandidat und Upload-Absicht: bleibt, wie es kam", async () => {
    const { api, asset, set, files } = await setup();
    const version = await api("POST", `/assets/${asset.id}/versions`, {
      files,
      metadata: { checks: CHECKS },
    });
    expect(version.status).toBe(201);
    expect(version.body.metadata.checks).toEqual(CHECKS);
    const candidate = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files, metadata: { checks: CHECKS } }],
    });
    expect(candidate.status).toBe(201);
    expect(candidate.body.items[0].metadata.checks).toEqual(CHECKS);
    const intent = await api("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "model.png",
      metadata: { checks: CHECKS },
    });
    expect(intent.status).toBe(201);
  });

  test("ungültig oder Doppelname → 422 invalid an Version, Kandidat und Upload-Absicht; nichts entsteht", async () => {
    const { api, asset, set, files } = await setup();
    const version = await api("POST", `/assets/${asset.id}/versions`, {
      files,
      metadata: { checks: TWICE },
    });
    const candidate = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files, metadata: { checks: [{ name: "a", pass: "ja" }] } }],
    });
    const intent = await api("POST", "/upload-intents", {
      target: { kind: "candidate", setId: set.id },
      path: "model.png",
      metadata: { checks: TWICE },
    });
    for (const res of [version, candidate, intent]) {
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("invalid");
      expect(res.body.error.message).toMatch(/^Ungültiges metadata\.checks: /);
    }
    expect(version.body.error.message).toContain("„triangles“ kommt mehrfach vor");
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.candidates).toHaveLength(0);
  });
});

describe("PATCH …/versions/{n}", () => {
  test("gültige Checks ersetzen die Metadaten; Doppelname → 422 invalid, nichts geändert", async () => {
    const { api, asset } = await setup();
    const bad = await api("PATCH", `/assets/${asset.id}/versions/1`, {
      metadata: { farbe: "blau", checks: TWICE },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("invalid");
    expect(bad.body.error.message).toContain("kommt mehrfach vor");
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.metadata).toEqual({
      farbe: "rot",
    });
    const good = await api("PATCH", `/assets/${asset.id}/versions/1`, {
      metadata: { farbe: "rot", checks: CHECKS },
    });
    expect(good.status).toBe(200);
    expect(good.body.metadata).toEqual({ farbe: "rot", checks: CHECKS });
  });
});
