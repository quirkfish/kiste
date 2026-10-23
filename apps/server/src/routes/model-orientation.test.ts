// Ausrichtung und Einheit von OBJ/STL (`metadata.model`, #286): Prüfen beim Anlegen (Version, Upload-Absicht), Setzen,
// Ändern und Entfernen über `PATCH …/versions/{n}`, Rolle Bearbeiter, Audit `version.updated`, Anker `surface` am OBJ.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type App = ReturnType<typeof testApp>;

const auditRows = (t: App) =>
  t.db.$client
    .prepare("SELECT action, target_type, details FROM audit_events ORDER BY id")
    .all() as { action: string; target_type: string; details: string }[];

/** Projekt, ein Modell-Asset mit einem OBJ als Version 1 (Metadaten `farbe`); dazu Menschen je Rolle. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "DnD" });
  const asset = (await t.api("POST", "/assets", { project: "dnd", name: "Nystral" })).body;
  const sha256 = await t.upload("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", "application/octet-stream");
  const files = [{ path: "nystral.obj", sha256, role: "main" }];
  expect(
    (await t.api("POST", `/assets/${asset.id}/versions`, { files, metadata: { farbe: "rot" } }))
      .status,
  ).toBe(201);
  const people = {
    editor: t.user("eddi", { projects: { dnd: "editor" } }),
    commenter: t.user("cora", { projects: { dnd: "commenter" } }),
    viewer: t.user("vera", { projects: { dnd: "viewer" } }),
  };
  return { ...t, asset, files, people };
}

describe("metadata.model beim Anlegen", () => {
  test("gültig bleibt, wie es kam; ungültig → 422 invalid an Version und Upload-Absicht", async () => {
    const { api, asset, files } = await setup();
    const ok = await api("POST", `/assets/${asset.id}/versions`, {
      files,
      metadata: { model: { up: "z", unit: "mm" } },
    });
    expect(ok.status).toBe(201);
    expect(ok.body.metadata.model).toEqual({ up: "z", unit: "mm" });

    const version = await api("POST", `/assets/${asset.id}/versions`, {
      files,
      metadata: { model: { up: "x" } },
    });
    const intent = await api("POST", "/upload-intents", {
      target: { kind: "version", assetId: asset.id },
      path: "nystral.obj",
      metadata: { model: { unit: "km" } },
    });
    for (const res of [version, intent]) {
      expect([res.status, res.body.error.code]).toEqual([422, "invalid"]);
      expect(res.body.error.message).toMatch(/^Ungültiges metadata\.model: /);
    }
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(2);
  });
});

describe("PATCH …/versions/{n} mit `model`", () => {
  test("setzt, ändert und entfernt nur `metadata.model`; die übrigen Metadaten bleiben; je Änderung eine Audit-Zeile", async () => {
    const t = await setup();
    const { asset, people } = t;
    const before = auditRows(t).length;
    const patch = (model: unknown) =>
      people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, { model });

    const set = await patch({ up: "z", unit: "mm" });
    expect(set.status).toBe(200);
    expect(set.body.metadata).toMatchObject({ farbe: "rot", model: { up: "z", unit: "mm" } });

    // Dieselbe Angabe noch einmal ist keine Änderung und schreibt nichts.
    await patch({ up: "z", unit: "mm" });
    const changed = await patch({ up: "z", unit: "cm" });
    expect(changed.body.metadata.model).toEqual({ up: "z", unit: "cm" });

    const removed = await patch(null);
    expect(removed.status).toBe(200);
    expect(removed.body.metadata.farbe).toBe("rot");
    expect(removed.body.metadata).not.toHaveProperty("model");

    const updated = {
      action: "version.updated",
      target_type: "version",
      details: JSON.stringify({ number: 1, fields: ["metadata"] }),
    };
    expect(auditRows(t).slice(before)).toEqual([updated, updated, updated]);
  });

  test("ungültig → 422 invalid, über `model` wie über `metadata`; nichts ändert sich", async () => {
    const { api, asset, people } = await setup();
    for (const [body, message] of [
      [{ model: { up: "x" } }, 'up muss "y" oder "z" sein'],
      [{ model: { unit: "km" } }, 'unit muss "mm", "cm", "m" oder "in" sein'],
      [{ model: { up: "z", scale: 2 } }, "kennt scale nicht"],
      [{ model: "z" }, "Ungültiges metadata.model"],
      [{ metadata: { model: { up: "Z" } } }, 'up muss "y" oder "z" sein'],
    ] as const) {
      const res = await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([422, "invalid"]);
      expect(res.body.error.message).toMatch(/^Ungültiges metadata\.model/);
      expect(res.body.error.message).toContain(message);
    }
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.metadata).toEqual({
      farbe: "rot",
    });
  });

  test("ein Formatfehler außerhalb von `model` bleibt 400", async () => {
    const { asset, people } = await setup();
    const res = await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, {
      model: { up: "z" },
      status: "approved",
    });
    expect(res.status).toBe(400);
  });

  test("Rolle unter Bearbeiter → 403 insufficient_role", async () => {
    const { asset, people } = await setup();
    for (const who of [people.commenter, people.viewer]) {
      const res = await who.request("PATCH", `/assets/${asset.id}/versions/1`, {
        model: { up: "z", unit: "mm" },
      });
      expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
    }
  });
});

test("ein Kommentar mit Anker `surface` am OBJ wird angenommen (der Viewer zeigt es direkt)", async () => {
  const { asset, people } = await setup();
  const res = await people.commenter.request("POST", `/assets/${asset.id}/comments`, {
    body: "Die Nase ist zu spitz",
    anchor: {
      kind: "surface",
      position: [0, 0.04, 0.01],
      node: "Body",
      camera: { position: [0.1, 0.05, 0.1], target: [0, 0.02, 0], fov: 45 },
    },
  });
  expect(res.status).toBe(201);
  expect(res.body.anchor).toMatchObject({ kind: "surface", node: "Body" });
});
