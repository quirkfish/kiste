import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  await t.api("POST", "/projects", { name: "Archiv" });
  return t;
}

describe("/assets", () => {
  test("create, read by ID and reference, change", async () => {
    const { api } = await setup();

    const created = await api("POST", "/assets", {
      project: "moonbase",
      name: "Salvage Tug Hull",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      ref: "moonbase/salvage-tug-hull",
      type: "other",
      typeAuto: true,
      status: null,
      currentVersion: null,
      url: "http://localhost:3000/p/moonbase/a/salvage-tug-hull",
    });
    const { id } = created.body;

    expect((await api("GET", `/assets/${id}`)).body.name).toBe("Salvage Tug Hull");
    expect((await api("GET", "/assets/by-ref?ref=moonbase/salvage-tug-hull")).body.id).toBe(id);
    expect((await api("GET", "/assets/by-ref?ref=moonbase/nix")).status).toBe(404);

    const updated = await api("PATCH", `/assets/${id}`, { name: "Hull", type: "model" });
    expect(updated.body).toMatchObject({
      name: "Hull",
      slug: "salvage-tug-hull",
      type: "model",
      typeAuto: false,
    });
    expect((await api("PATCH", `/assets/${id}`, { slug: "hull" })).body.ref).toBe("moonbase/hull");
  });

  test("archive, restore and move", async () => {
    const { api } = await setup();
    const { body: anchor } = await api("POST", "/assets", { project: "moonbase", name: "Anchor" });
    await api("POST", "/assets", { project: "archiv", name: "Anchor" });

    await api("POST", `/assets/${anchor.id}/archive`);
    expect((await api("GET", "/assets?project=moonbase")).body.items).toHaveLength(0);
    expect((await api("GET", "/assets?project=moonbase&archive=archived")).body.items).toHaveLength(
      1,
    );
    await api("POST", `/assets/${anchor.id}/unarchive`);

    const moved = await api("POST", `/assets/${anchor.id}/move`, { project: "archiv" });
    expect(moved.body).toMatchObject({ projectSlug: "archiv", ref: "archiv/anchor-2" });
    expect((await api("POST", `/assets/${anchor.id}/move`, { project: "nix" })).status).toBe(404);
  });

  test("list: filters and cursor pagination", async () => {
    const { api } = await setup();
    for (const [project, name, type] of [
      ["moonbase", "Image 1", "image"],
      ["moonbase", "Image 2", "image"],
      ["moonbase", "Modell", "model"],
      ["archiv", "Image 3", "image"],
    ]) {
      await api("POST", "/assets", { project, name, type });
    }

    const images = await api("GET", "/assets?type=image");
    expect(images.body.items.map((a: { name: string }) => a.name)).toEqual([
      "Image 3",
      "Image 2",
      "Image 1",
    ]);
    const sb = await api("GET", "/assets?project=moonbase&type=image");
    expect(sb.body.items).toHaveLength(2);
    expect((await api("GET", "/assets?status=approved")).body.items).toEqual([]);

    const page1 = await api("GET", "/assets?limit=3");
    expect(page1.body.items).toHaveLength(3);
    await api("POST", "/assets", { project: "archiv", name: "New" });
    const page2 = await api("GET", `/assets?limit=3&cursor=${page1.body.nextCursor}`);
    expect(page2.body.items.map((a: { name: string }) => a.name)).toEqual(["Image 1"]);
    expect(page2.body.nextCursor).toBeUndefined();

    expect((await api("GET", "/assets?limit=0")).status).toBe(400);
    expect((await api("GET", "/assets?project=nix")).status).toBe(404);
  });

  test("errors on creation: unknown project 404, slug taken 409", async () => {
    const { api } = await setup();
    expect((await api("POST", "/assets", { project: "nix", name: "A" })).status).toBe(404);
    await api("POST", "/assets", { project: "moonbase", name: "A", slug: "a" });
    expect(
      (await api("POST", "/assets", { project: "moonbase", name: "B", slug: "a" })).status,
    ).toBe(409);
  });

  test("strict (AssetCreate): an unknown field gives 400 and creates nothing, also when changing", async () => {
    const { api } = await setup();
    const created = await api("POST", "/assets", {
      project: "moonbase",
      name: "Anchor",
      colour: "rust",
    });
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe("validation_failed");
    expect((await api("GET", "/assets?project=moonbase")).body.items).toEqual([]);
    const { body: asset } = await api("POST", "/assets", { project: "moonbase", name: "A" });
    const patched = await api("PATCH", `/assets/${asset.id}`, { name: "B", status: "approved" });
    expect(patched.status).toBe(400);
    expect((await api("GET", `/assets/${asset.id}`)).body.name).toBe("A");
  });

  describe("tags on creation (F-46)", () => {
    test("description and tags in one call: normalized, readable and findable right away", async () => {
      const { api } = await setup();
      const created = await api("POST", "/assets", {
        project: "moonbase",
        name: "Nebula",
        description: "Calm and wide",
        tags: ["Style/Rust", "style/rust", "Ship"],
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        description: "Calm and wide",
        tags: ["ship", "style/rust"],
      });
      expect((await api("GET", `/assets/${created.body.id}`)).body.tags).toEqual([
        "ship",
        "style/rust",
      ]);
      expect(
        (await api("GET", "/search?q=rust")).body.items.map((a: { ref: string }) => a.ref),
      ).toEqual(["moonbase/nebula"]);
      expect((await api("GET", "/tags?prefix=sty")).body.items).toEqual([
        { name: "style/rust", count: 1 },
      ]);
    });

    test("with a first version (shortcut): asset, tags and version are created together", async () => {
      const { api, upload } = await setup();
      const sha256 = await upload("Note", "text/plain");
      const created = await api("POST", "/assets", {
        project: "moonbase",
        name: "Note",
        tags: ["Ship"],
        version: { files: [{ path: "note.txt", sha256, role: "main" }] },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ tags: ["ship"], currentVersion: 1 });
    });

    test.each([
      ["an invalid tag", ["good", "broken?"]],
      ["a tag of slashes", ["/"]],
    ])("%s: 422 `invalid`, and neither asset nor tags nor version are created", async (_, tags) => {
      const { api, upload } = await setup();
      const sha256 = await upload("Note", "text/plain");
      const files = [{ path: "note.txt", sha256, role: "main" }];
      for (const body of [
        { project: "moonbase", name: "Nebula", tags },
        { project: "moonbase", name: "Nebula", tags, version: { files } },
      ]) {
        const refused = await api("POST", "/assets", body);
        expect(refused.status).toBe(422);
        expect(refused.body.error.code).toBe("invalid");
      }
      expect((await api("GET", "/assets?project=moonbase")).body.items).toEqual([]);
      expect((await api("GET", "/tags")).body.items).toEqual([]);
    });

    test("too many or too long tags: 400 `validation_failed`, nothing created", async () => {
      const { api } = await setup();
      const tooMany = Array.from({ length: 101 }, (_, i) => `tag${i}`);
      const tooLong = ["x".repeat(101)];
      for (const tags of [tooMany, tooLong, [42]]) {
        const refused = await api("POST", "/assets", { project: "moonbase", name: "A", tags });
        expect(refused.status).toBe(400);
        expect(refused.body.error.code).toBe("validation_failed");
      }
      // Exactly 100 tags of 100 characters each pass, as with `PUT /assets/{id}/tags`.
      const limit = Array.from({ length: 100 }, (_, i) => `${i}`.padStart(100, "x"));
      const created = await api("POST", "/assets", {
        project: "moonbase",
        name: "A",
        tags: limit,
      });
      expect(created.status).toBe(201);
      expect(created.body.tags).toHaveLength(100);
      expect((await api("GET", "/assets?project=moonbase")).body.items).toHaveLength(1);
    });

    test("`PATCH /assets/{id}` takes no `tags`: only `PUT /assets/{id}/tags` changes the tags", async () => {
      const { api } = await setup();
      const { body: asset } = await api("POST", "/assets", {
        project: "moonbase",
        name: "A",
        tags: ["ship"],
      });
      const patched = await api("PATCH", `/assets/${asset.id}`, { name: "B", tags: [] });
      expect(patched.status).toBe(400);
      expect(patched.body.error.code).toBe("validation_failed");
      expect((await api("GET", `/assets/${asset.id}`)).body).toMatchObject({
        name: "A",
        tags: ["ship"],
      });
    });

    test("an upload intent for a new asset takes no `tags` (only `POST /assets`)", async () => {
      const { api } = await setup();
      const refused = await api("POST", "/upload-intents", {
        target: { kind: "asset", project: "moonbase", name: "Anchor", tags: ["ship"] },
        path: "anchor.png",
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("validation_failed");
    });
  });

  test("without a token 401", async () => {
    const { app } = testApp();
    expect((await app.request("/api/v1/assets")).status).toBe(401);
    expect((await app.request("/api/v1/projects")).status).toBe(401);
  });
});

describe("OpenAPI", () => {
  test("documents all endpoints", async () => {
    const { app } = testApp();
    const doc = (await (await app.request("/api/v1/openapi.json")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const endpoints = Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(endpoints.sort()).toEqual(
      [
        "GET /health",
        "GET /setup",
        "POST /setup",
        "POST /auth/login",
        "POST /auth/logout",
        "GET /auth/me",
        "POST /auth/password",
        "GET /projects",
        "POST /projects",
        "GET /projects/{project}",
        "PATCH /projects/{project}",
        "POST /projects/{project}/archive",
        "POST /projects/{project}/unarchive",
        "DELETE /projects/{project}",
        "GET /projects/{project}/deletion-preview",
        "GET /projects/{project}/storage",
        "GET /storage",
        "GET /projects/{project}/members",
        "POST /projects/{project}/members",
        "PATCH /projects/{project}/members/{userId}",
        "DELETE /projects/{project}/members/{userId}",
        "GET /assets",
        "POST /assets",
        "GET /assets/by-ref",
        "GET /assets/{id}",
        "PATCH /assets/{id}",
        "POST /assets/{id}/archive",
        "POST /assets/{id}/unarchive",
        "POST /assets/{id}/trash",
        "POST /assets/{id}/restore",
        "DELETE /assets/{id}",
        "PUT /assets/{id}/deletion-suggestion",
        "DELETE /assets/{id}/deletion-suggestion",
        "PUT /assets/{id}/needed",
        "DELETE /assets/{id}/needed",
        "POST /assets/{id}/move",
        "GET /assets/{id}/versions",
        "POST /assets/{id}/versions",
        "GET /assets/{id}/versions/{n}",
        "PATCH /assets/{id}/versions/{n}",
        "POST /assets/{id}/versions/{n}/make-current",
        "POST /assets/{id}/versions/{n}/status",
        "GET /assets/{id}/versions/{n}/status-history",
        "GET /assets/{id}/status-history",
        "PUT /blobs",
        "GET /blobs/{sha256}",
        "GET /assets/{id}/versions/{n}/files/{path}",
        "GET /assets/{id}/versions/{n}/renditions",
        "POST /assets/{id}/versions/{n}/renditions",
        "POST /assets/{id}/versions/{n}/renditions/regenerate",
        "POST /uploads",
        "POST /upload-intents",
        "PUT /upload-intents/{id}",
        "POST /download-urls",
        "GET /downloads/{id}",
        "GET /shared/{token}",
        "GET /shared/{token}/files/{path}",
        "GET /shared/{token}/renditions/{kind}",
        "PUT /assets/{id}/tags",
        "GET /tags",
        "GET /search",
        "GET /assets/{id}/comments",
        "POST /assets/{id}/comments",
        "GET /comments/{id}",
        "PATCH /comments/{id}",
        "DELETE /comments/{id}",
        "POST /comments/{id}/resolve",
        "POST /comments/{id}/reopen",
        "GET /users",
        "GET /audit",
        "POST /projects/{project}/candidate-sets",
        "POST /projects/{project}/cast/trash",
        "PUT /projects/{project}/usage",
        "GET /assets/{id}/usage",
        "GET /projects/{project}/consumers",
        "DELETE /projects/{project}/consumers/{consumer}",
        "GET /projects/{project}/candidate-sets",
        "GET /candidate-sets/{id}",
        "GET /assets/{id}/runs",
        "POST /candidate-sets/{id}/candidates",
        "POST /candidate-sets/{id}/promote",
        "PUT /candidate-sets/{id}/decision",
        "PUT /candidate-sets/{id}/favorite",
        "PUT /candidate-sets/{id}/built",
        "GET /feedback/open",
        "GET /inbox",
        "GET /inbox/counts",
        "GET /projects/{project}/cast",
        "PUT /projects/{project}/seen",
        "GET /cast/counts",
        "GET /tokens",
        "POST /tokens",
        "POST /tokens/{id}/revoke",
        "GET /agents",
        "POST /agents",
        "PATCH /agents/{id}",
        "POST /agents/{id}/disable",
        "POST /agents/{id}/enable",
        "GET /agents/{id}/tokens",
        "POST /agents/{id}/tokens",
        "POST /agents/{id}/tokens/{tokenId}/revoke",
        "GET /accounts",
        "PATCH /accounts/{id}",
        "POST /accounts/{id}/disable",
        "POST /accounts/{id}/enable",
        "POST /accounts/{id}/password-reset",
        "PATCH /auth/me",
        "GET /invitations",
        "POST /invitations",
        "POST /invitations/{id}/revoke",
        "POST /account-links/lookup",
        "POST /account-links/redeem",
        "POST /share-links",
        "GET /assets/{id}/share-links",
        "POST /share-links/{id}/revoke",
      ].sort(),
    );
  });
});
