import { insertVersion } from "@kiste/core/db";
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const { body: asset } = await t.api("POST", "/assets", { project: "moonbase", name: "Anchor" });
  return { ...t, asset };
}

describe("versions", () => {
  test("create, list, read; every new version becomes current", async () => {
    const { api, upload, asset } = await setup();
    const png = await upload("v1", "image/png");
    const png2 = await upload("v2", "image/png");
    const tex = await upload("textur", "image/webp");

    const v1 = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "anchor.png", sha256: png, role: "main" }],
      note: "first draft",
      provenance: { tool: "comfyui", seed: 42 },
    });
    expect(v1.status).toBe(201);
    expect(v1.body).toMatchObject({
      number: 1,
      status: "draft",
      note: "first draft",
      provenance: { seed: 42 },
    });
    expect(v1.body.files).toEqual([
      { path: "anchor.png", sha256: png, role: "main", size: 2, mime: "image/png" },
    ]);

    const v2 = await api("POST", `/assets/${asset.id}/versions`, {
      files: [
        { path: "tex/a.webp", sha256: tex, role: "extra" },
        { path: "anchor.png", sha256: png2, role: "main" },
      ],
    });
    expect(v2.body.number).toBe(2);
    expect(v2.body.files.map((f: { path: string }) => f.path)).toEqual([
      "anchor.png",
      "tex/a.webp",
    ]);

    const asset2 = await api("GET", `/assets/${asset.id}`);
    expect(asset2.body).toMatchObject({ currentVersion: 2, type: "image", status: "draft" });

    const list = await api("GET", `/assets/${asset.id}/versions`);
    expect(list.body.items.map((v: { number: number }) => v.number)).toEqual([1, 2]);
    expect((await api("GET", `/assets/${asset.id}/versions/1`)).body.note).toBe("first draft");
    expect((await api("GET", `/assets/${asset.id}/versions/9`)).status).toBe(404);
  });

  test("make an older version current again, change note and metadata", async () => {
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
      note: "fits",
      metadata: { stil: "lowpoly" },
    });
    expect(patched.body).toMatchObject({
      status: "draft",
      note: "fits",
      metadata: { stil: "lowpoly" },
    });
  });

  test("D-4 (#37): an agent makes an older version current only if it is not rejected; humans may", async () => {
    const { api, upload, asset, agent, token, user } = await setup();
    const bot = token(agent("comfy-bot").id);
    const ed = user("ed", { projects: { moonbase: "editor" } });
    for (const content of ["v1", "v2", "v3"]) {
      const sha = await upload(content, "image/png", bot);
      const files = [{ path: "a.png", sha256: sha, role: "main" }];
      expect((await bot.request("POST", `/assets/${asset.id}/versions`, { files })).status).toBe(
        201,
      );
    }
    await api("POST", `/assets/${asset.id}/versions/1/status`, { status: "rejected" });
    const current = (who: typeof bot | typeof ed, n: number) =>
      who.request("POST", `/assets/${asset.id}/versions/${n}/make-current`);
    const refused = await current(bot, 1);
    expect([refused.status, refused.body.error.code]).toEqual([403, "agent_rejected_version"]);
    expect((await api("GET", `/assets/${asset.id}`)).body.currentVersion).toBe(3);
    // Its own drafts it may roll back to; a human may bring back the rejected one.
    expect((await current(bot, 2)).body.currentVersion).toBe(2);
    expect((await current(ed, 1)).body.currentVersion).toBe(1);
    // Already current: nothing changes, so nothing to refuse.
    expect((await current(bot, 1)).status).toBe(200);
  });

  test("PATCH is strict: `status` and other unknown fields give 400, nothing changes", async () => {
    const { api, upload, asset } = await setup();
    const sha = await upload("x", "image/png");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.png", sha256: sha, role: "main" }],
    });
    const patch = (body: unknown) => api("PATCH", `/assets/${asset.id}/versions/1`, body);

    for (const body of [
      { status: "approved" },
      { status: "approved", note: "fits" },
      { files: [] },
      { note: "x", unbekannt: 1 },
    ]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_failed");
    }
    const version = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(version).toMatchObject({ status: "draft", note: "" });
    expect(version.files).toHaveLength(1);
    expect((await api("GET", `/assets/${asset.id}/versions/1/status-history`)).body.items).toEqual(
      [],
    );
    // An empty body and the allowed fields still go through.
    expect((await patch({})).status).toBe(200);
    expect((await patch({ note: "ok" })).body.note).toBe("ok");
  });

  test("version with an unknown blob → 422, invalid inputs → 400/422", async () => {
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
    // Strict (VersionCreate): a typo like `provenace` does not get lost silently.
    const typo = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a", sha256: sha, role: "main" }],
      provenace: { tool: "comfyui" },
    });
    expect(typo.status).toBe(400);
    expect(typo.body.error.code).toBe("validation_failed");
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toEqual([]);
    expect(
      (
        await api("POST", "/assets/nix/versions", {
          files: [{ path: "a", sha256: sha, role: "main" }],
        })
      ).status,
    ).toBe(404);
  });
});

describe("shortcut: asset with a first version", () => {
  test("creates both; if the version fails, no asset is created either", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload("glb", "model/gltf-binary");

    const created = await api("POST", "/assets", {
      project: "p",
      name: "Hull",
      version: {
        files: [{ path: "hull.glb", sha256: sha, role: "main" }],
        provenance: { tool: "blender" },
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ ref: "p/hull", type: "model", currentVersion: 1 });

    const failed = await api("POST", "/assets", {
      project: "p",
      name: "Kaputt",
      version: { files: [{ path: "x", sha256: "e".repeat(64), role: "main" }] },
    });
    expect(failed.status).toBe(422);
    expect((await api("GET", "/assets/by-ref?ref=p/broken")).status).toBe(404);

    // Strict in the supplied version too (VersionCreate): no asset without its version.
    const unknown = await api("POST", "/assets", {
      project: "p",
      name: "Getippt",
      version: { files: [{ path: "a.glb", sha256: sha, role: "main" }], provenace: {} },
    });
    expect([unknown.status, unknown.body.error.code]).toEqual([400, "validation_failed"]);
    expect((await api("GET", "/assets/by-ref?ref=p/getippt")).status).toBe(404);
  });
});

describe("paging and size limits (S-05)", () => {
  test("500 versions come in pages of at most 200, all of them, oldest first", async () => {
    const { api, upload, asset, db } = await setup();
    const sha = await upload("x", "image/png");
    // Directly in the database: 500 requests would take long and test nothing more.
    db.transaction((tx) => {
      for (let i = 0; i < 500; i++) {
        insertVersion(tx, {
          assetId: asset.id,
          files: [{ path: "a.png", sha256: sha, role: "main" }],
        });
      }
    });
    const first = await api("GET", `/assets/${asset.id}/versions`);
    expect(first.body.items).toHaveLength(50);
    expect(first.body.nextCursor).toBe("50");
    const numbers: number[] = [];
    let cursor: string | undefined;
    do {
      const query = cursor ? `?limit=200&cursor=${cursor}` : "?limit=200";
      const page = await api("GET", `/assets/${asset.id}/versions${query}`);
      expect(page.status).toBe(200);
      expect(page.body.items.length).toBeLessThanOrEqual(200);
      numbers.push(...page.body.items.map((v: { number: number }) => v.number));
      cursor = page.body.nextCursor;
    } while (cursor);
    expect(numbers).toEqual(Array.from({ length: 500 }, (_, i) => i + 1));
    expect((await api("GET", `/assets/${asset.id}/versions?limit=201`)).status).toBe(400);
    expect((await api("GET", `/assets/${asset.id}/versions?cursor=abc`)).status).toBe(400);
  });

  test("metadata or provenance over 256 KiB → 422 too_large, on every way in", async () => {
    const { api, upload, asset } = await setup();
    const sha = await upload("x", "image/png");
    const big = { workflow: "x".repeat(300 * 1024) };
    const fits = { workflow: "x".repeat(200 * 1024) };
    const files = [{ path: "a.png", sha256: sha, role: "main" }];
    const tooLarge = (res: { status: number; body: { error: { code: string } } }) =>
      expect([res.status, res.body.error?.code]).toEqual([422, "too_large"]);

    tooLarge(await api("POST", `/assets/${asset.id}/versions`, { files, provenance: big }));
    tooLarge(await api("POST", `/assets/${asset.id}/versions`, { files, metadata: big }));
    tooLarge(
      await api("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "a.png",
        provenance: big,
      }),
    );
    tooLarge(
      await api("POST", "/projects/moonbase/candidate-sets", { name: "Run", provenance: big }),
    );
    const created = await api("POST", `/assets/${asset.id}/versions`, { files, provenance: fits });
    expect(created.status).toBe(201);
    tooLarge(await api("PATCH", `/assets/${asset.id}/versions/1`, { metadata: big }));

    // A candidate's own provenance and the set's shared one fit each, but not together.
    const set = await api("POST", "/projects/moonbase/candidate-sets", {
      name: "Run 2",
      provenance: fits,
    });
    expect(set.status).toBe(201);
    tooLarge(
      await api("POST", `/assets/${set.body.id}/versions`, {
        files,
        provenance: { other: "y".repeat(200 * 1024) },
      }),
    );
  });
});
