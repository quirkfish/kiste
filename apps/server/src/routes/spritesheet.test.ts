// Sprite sheets (`metadata.spritesheet`): checking on creation (version, candidate, upload intent), adding and changing
// later via `PATCH …/versions/{n}` on version and candidate, role editor, audit `version.updated`, grid in the search.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

type App = ReturnType<typeof testApp>;

const SHEET = { columns: 4, rows: 4, frames: 13, fps: 12 };

const auditRows = (t: App) =>
  t.db.$client
    .prepare("SELECT action, target_type, details FROM audit_events ORDER BY id")
    .all() as { action: string; target_type: string; details: string }[];

/** Project, an image asset with version 1 (metadata `color`) and a set with one candidate; plus humans per role. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const asset = (await t.api("POST", "/assets", { project: "moonbase", name: "Explosion" })).body;
  const sha256 = await t.upload("sheet", "image/png");
  const files = [{ path: "sheet.png", sha256, role: "main" }];
  expect(
    (await t.api("POST", `/assets/${asset.id}/versions`, { files, metadata: { color: "red" } }))
      .status,
  ).toBe(201);
  const set = (await t.api("POST", "/projects/moonbase/candidate-sets", { name: "VFX-Run" })).body;
  const added = await t.api("POST", `/candidate-sets/${set.id}/candidates`, {
    candidates: [{ files, metadata: { spritesheet: SHEET } }],
  });
  expect(added.status).toBe(201);
  const people = {
    editor: t.user("eddi", { projects: { moonbase: "editor" } }),
    commenter: t.user("cora", { projects: { moonbase: "commenter" } }),
    viewer: t.user("vera", { projects: { moonbase: "viewer" } }),
  };
  return { ...t, asset, set, files, sha256, people, candidate: added.body.items[0] };
}

describe("metadata.spritesheet on creation", () => {
  test("a candidate carries the grid as it came", async () => {
    const { candidate } = await setup();
    expect(candidate.metadata.spritesheet).toEqual(SHEET);
  });

  test("invalid → 422 invalid on version, candidate and upload intent; nothing is created", async () => {
    const { api, asset, set, files } = await setup();
    const bad = { spritesheet: { columns: 4, rows: 4, frames: 17 } };
    const version = await api("POST", `/assets/${asset.id}/versions`, { files, metadata: bad });
    const candidate = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [{ files, metadata: bad }],
    });
    const intent = await api("POST", "/upload-intents", {
      target: { kind: "candidate", setId: set.id },
      path: "sheet.png",
      metadata: { spritesheet: { columns: 4, rows: 4, cols: 4 } },
    });
    for (const res of [version, candidate, intent]) {
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("invalid");
      expect(res.body.error.message).toMatch(/^Invalid metadata\.spritesheet: /);
    }
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.candidates).toHaveLength(1);
  });
});

describe("adding later via PATCH …/versions/{n}", () => {
  test("on a version: only sets the grid, the other metadata stays; null removes it; audit row", async () => {
    const t = await setup();
    const { asset, people } = t;
    const before = auditRows(t).length;
    const set = await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, {
      spritesheet: { columns: 8, rows: 8 },
    });
    expect(set.status).toBe(200);
    expect(set.body.metadata).toMatchObject({ color: "red", spritesheet: { columns: 8, rows: 8 } });
    const rows = auditRows(t).slice(before);
    expect(rows).toEqual([
      {
        action: "version.updated",
        target_type: "version",
        details: JSON.stringify({ number: 1, fields: ["metadata"] }),
      },
    ]);

    // The same grid again is no change and writes nothing.
    await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, {
      spritesheet: { columns: 8, rows: 8 },
    });
    expect(auditRows(t).slice(before)).toHaveLength(1);

    const removed = await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, {
      spritesheet: null,
    });
    expect(removed.body.metadata.color).toBe("red");
    expect(removed.body.metadata).not.toHaveProperty("spritesheet");
  });

  test("on a candidate (n = candidate number); the candidate list shows it right away", async () => {
    const { set, people } = await setup();
    const res = await people.editor.request("PATCH", `/assets/${set.id}/versions/1`, {
      spritesheet: { columns: 2, rows: 2, fps: 6 },
    });
    expect(res.status).toBe(200);
    const detail = await people.editor.request("GET", `/candidate-sets/${set.id}`);
    expect(detail.body.candidates[0].metadata.spritesheet).toEqual({ columns: 2, rows: 2, fps: 6 });
  });

  test("invalid → 422 invalid, via `spritesheet` as via `metadata`; nothing changes", async () => {
    const { api, asset, people } = await setup();
    for (const body of [
      { spritesheet: { columns: 0, rows: 4 } },
      { spritesheet: { columns: 4, rows: 4, fps: 121 } },
      { metadata: { spritesheet: { columns: 4, rows: 4, frames: 0 } } },
    ]) {
      const res = await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, body);
      expect([res.status, res.body.error.code], JSON.stringify(body)).toEqual([422, "invalid"]);
      expect(res.body.error.message).toMatch(/^Invalid metadata\.spritesheet: \w+ must /);
    }
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.metadata).toEqual(
      expect.not.objectContaining({ spritesheet: expect.anything() }),
    );
  });

  test("role below editor → 403 insufficient_role", async () => {
    const { asset, set, people } = await setup();
    for (const who of [people.commenter, people.viewer]) {
      for (const id of [asset.id, set.id]) {
        const res = await who.request("PATCH", `/assets/${id}/versions/1`, {
          spritesheet: { columns: 2, rows: 2 },
        });
        expect([res.status, res.body.error.code]).toEqual([403, "insufficient_role"]);
      }
    }
  });
});

describe("search", () => {
  test("a hit carries the grid of the current version, without a grid the field is missing", async () => {
    const { api, asset, people } = await setup();
    const before = await api("GET", "/search?project=moonbase");
    const hitOf = (body: { items: { id: string }[] }) =>
      body.items.find((hit) => hit.id === asset.id);
    expect(hitOf(before.body)).not.toHaveProperty("spritesheet");
    await people.editor.request("PATCH", `/assets/${asset.id}/versions/1`, {
      spritesheet: { columns: 8, rows: 4 },
    });
    const after = await api("GET", "/search?project=moonbase");
    expect(hitOf(after.body)).toMatchObject({ spritesheet: { columns: 8, rows: 4 } });
  });
});
