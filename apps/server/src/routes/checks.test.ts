// Self-check (`metadata.checks`): checking on creation (version, candidate, upload intent) and on change via
// `PATCH …/versions/{n}`; invalid or a duplicate name → 422 `invalid`, nothing is created or changed.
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

/** Project, an asset with version 1 (metadata `color`) and an empty candidate set. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const asset = (await t.api("POST", "/assets", { project: "moonbase", name: "Turret" })).body;
  const sha256 = await t.upload("model", "image/png");
  const files = [{ path: "model.png", sha256, role: "main" }];
  expect(
    (await t.api("POST", `/assets/${asset.id}/versions`, { files, metadata: { color: "red" } }))
      .status,
  ).toBe(201);
  const set = (await t.api("POST", "/projects/moonbase/candidate-sets", { name: "Run" })).body;
  return { ...t, asset, set, files };
}

describe("metadata.checks on creation", () => {
  test("valid on version, candidate and upload intent: stays as it came", async () => {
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

  test("invalid or duplicate name → 422 invalid on version, candidate and upload intent; nothing is created", async () => {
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
      expect(res.body.error.message).toMatch(/^Invalid metadata\.checks: /);
    }
    expect(version.body.error.message).toContain('name "triangles" occurs more than once');
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.candidates).toHaveLength(0);
  });
});

describe("PATCH …/versions/{n}", () => {
  test("valid checks replace the metadata; duplicate name → 422 invalid, nothing changed", async () => {
    const { api, asset } = await setup();
    const bad = await api("PATCH", `/assets/${asset.id}/versions/1`, {
      metadata: { color: "blue", checks: TWICE },
    });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe("invalid");
    expect(bad.body.error.message).toContain("occurs more than once");
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.metadata).toEqual({
      color: "red",
    });
    const good = await api("PATCH", `/assets/${asset.id}/versions/1`, {
      metadata: { color: "red", checks: CHECKS },
    });
    expect(good.status).toBe(200);
    expect(good.body.metadata).toEqual({ color: "red", checks: CHECKS });
  });
});
