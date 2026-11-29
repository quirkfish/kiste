import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Space Boys" });
  await t.api("POST", "/projects", { name: "Archiv" });
  return t;
}

describe("/assets", () => {
  test("anlegen, lesen per ID und Referenz, ändern", async () => {
    const { api } = await setup();

    const created = await api("POST", "/assets", {
      project: "space-boys",
      name: "Bergeschlepper Rumpf",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      ref: "space-boys/bergeschlepper-rumpf",
      type: "other",
      typeAuto: true,
      status: null,
      currentVersion: null,
      url: "http://localhost:3000/p/space-boys/a/bergeschlepper-rumpf",
    });
    const { id } = created.body;

    expect((await api("GET", `/assets/${id}`)).body.name).toBe("Bergeschlepper Rumpf");
    expect((await api("GET", "/assets/by-ref?ref=space-boys/bergeschlepper-rumpf")).body.id).toBe(
      id,
    );
    expect((await api("GET", "/assets/by-ref?ref=space-boys/nix")).status).toBe(404);

    const updated = await api("PATCH", `/assets/${id}`, { name: "Rumpf", type: "model" });
    expect(updated.body).toMatchObject({
      name: "Rumpf",
      slug: "bergeschlepper-rumpf",
      type: "model",
      typeAuto: false,
    });
    expect((await api("PATCH", `/assets/${id}`, { slug: "rumpf" })).body.ref).toBe(
      "space-boys/rumpf",
    );
  });

  test("archivieren, wiederherstellen und verschieben", async () => {
    const { api } = await setup();
    const { body: anker } = await api("POST", "/assets", { project: "space-boys", name: "Anker" });
    await api("POST", "/assets", { project: "archiv", name: "Anker" });

    await api("POST", `/assets/${anker.id}/archive`);
    expect((await api("GET", "/assets?project=space-boys")).body.items).toHaveLength(0);
    expect(
      (await api("GET", "/assets?project=space-boys&archive=archived")).body.items,
    ).toHaveLength(1);
    await api("POST", `/assets/${anker.id}/unarchive`);

    const moved = await api("POST", `/assets/${anker.id}/move`, { project: "archiv" });
    expect(moved.body).toMatchObject({ projectSlug: "archiv", ref: "archiv/anker-2" });
    expect((await api("POST", `/assets/${anker.id}/move`, { project: "nix" })).status).toBe(404);
  });

  test("Liste: Filter und Cursor-Pagination", async () => {
    const { api } = await setup();
    for (const [project, name, type] of [
      ["space-boys", "Bild 1", "image"],
      ["space-boys", "Bild 2", "image"],
      ["space-boys", "Modell", "model"],
      ["archiv", "Bild 3", "image"],
    ]) {
      await api("POST", "/assets", { project, name, type });
    }

    const images = await api("GET", "/assets?type=image");
    expect(images.body.items.map((a: { name: string }) => a.name)).toEqual([
      "Bild 3",
      "Bild 2",
      "Bild 1",
    ]);
    const sb = await api("GET", "/assets?project=space-boys&type=image");
    expect(sb.body.items).toHaveLength(2);
    expect((await api("GET", "/assets?status=approved")).body.items).toEqual([]);

    const page1 = await api("GET", "/assets?limit=3");
    expect(page1.body.items).toHaveLength(3);
    await api("POST", "/assets", { project: "archiv", name: "Neu" });
    const page2 = await api("GET", `/assets?limit=3&cursor=${page1.body.nextCursor}`);
    expect(page2.body.items.map((a: { name: string }) => a.name)).toEqual(["Bild 1"]);
    expect(page2.body.nextCursor).toBeUndefined();

    expect((await api("GET", "/assets?limit=0")).status).toBe(400);
    expect((await api("GET", "/assets?project=nix")).status).toBe(404);
  });

  test("Fehler beim Anlegen: unbekanntes Projekt 404, Slug vergeben 409", async () => {
    const { api } = await setup();
    expect((await api("POST", "/assets", { project: "nix", name: "A" })).status).toBe(404);
    await api("POST", "/assets", { project: "space-boys", name: "A", slug: "a" });
    expect(
      (await api("POST", "/assets", { project: "space-boys", name: "B", slug: "a" })).status,
    ).toBe(409);
  });

  test("strikt (AssetCreate): ein unbekanntes Feld ergibt 400 und legt nichts an, auch beim Ändern", async () => {
    const { api } = await setup();
    const created = await api("POST", "/assets", {
      project: "space-boys",
      name: "Anker",
      colour: "rost",
    });
    expect(created.status).toBe(400);
    expect(created.body.error.code).toBe("validation_failed");
    expect((await api("GET", "/assets?project=space-boys")).body.items).toEqual([]);
    const { body: asset } = await api("POST", "/assets", { project: "space-boys", name: "A" });
    const patched = await api("PATCH", `/assets/${asset.id}`, { name: "B", status: "approved" });
    expect(patched.status).toBe(400);
    expect((await api("GET", `/assets/${asset.id}`)).body.name).toBe("A");
  });

  describe("Tags beim Anlegen (F-46)", () => {
    test("Beschreibung und Tags in einem Aufruf: normalisiert, sofort lesbar und auffindbar", async () => {
      const { api } = await setup();
      const created = await api("POST", "/assets", {
        project: "space-boys",
        name: "Nebel",
        description: "Ruhig und weit",
        tags: ["Stil/Rost", "stil/rost", "Schiff"],
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({
        description: "Ruhig und weit",
        tags: ["schiff", "stil/rost"],
      });
      expect((await api("GET", `/assets/${created.body.id}`)).body.tags).toEqual([
        "schiff",
        "stil/rost",
      ]);
      expect(
        (await api("GET", "/search?q=rost")).body.items.map((a: { ref: string }) => a.ref),
      ).toEqual(["space-boys/nebel"]);
      expect((await api("GET", "/tags?prefix=stil")).body.items).toEqual([
        { name: "stil/rost", count: 1 },
      ]);
    });

    test("mit erster Version (Kurzweg): Asset, Tags und Version entstehen zusammen", async () => {
      const { api, upload } = await setup();
      const sha256 = await upload("Notiz", "text/plain");
      const created = await api("POST", "/assets", {
        project: "space-boys",
        name: "Notiz",
        tags: ["Schiff"],
        version: { files: [{ path: "notiz.txt", sha256, role: "main" }] },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ tags: ["schiff"], currentVersion: 1 });
    });

    test.each([
      ["ein ungültiger Tag", ["gut", "kaputt?"]],
      ["ein Tag aus Schrägstrichen", ["/"]],
    ])("%s: 422 `invalid`, und weder Asset noch Tags noch Version entstehen", async (_, tags) => {
      const { api, upload } = await setup();
      const sha256 = await upload("Notiz", "text/plain");
      const files = [{ path: "notiz.txt", sha256, role: "main" }];
      for (const body of [
        { project: "space-boys", name: "Nebel", tags },
        { project: "space-boys", name: "Nebel", tags, version: { files } },
      ]) {
        const refused = await api("POST", "/assets", body);
        expect(refused.status).toBe(422);
        expect(refused.body.error.code).toBe("invalid");
      }
      expect((await api("GET", "/assets?project=space-boys")).body.items).toEqual([]);
      expect((await api("GET", "/tags")).body.items).toEqual([]);
    });

    test("zu viele oder zu lange Tags: 400 `validation_failed`, nichts angelegt", async () => {
      const { api } = await setup();
      const tooMany = Array.from({ length: 101 }, (_, i) => `tag${i}`);
      const tooLong = ["x".repeat(101)];
      for (const tags of [tooMany, tooLong, [42]]) {
        const refused = await api("POST", "/assets", { project: "space-boys", name: "A", tags });
        expect(refused.status).toBe(400);
        expect(refused.body.error.code).toBe("validation_failed");
      }
      // Genau 100 Tags zu je 100 Zeichen gehen durch, wie bei `PUT /assets/{id}/tags`.
      const limit = Array.from({ length: 100 }, (_, i) => `${i}`.padStart(100, "x"));
      const created = await api("POST", "/assets", {
        project: "space-boys",
        name: "A",
        tags: limit,
      });
      expect(created.status).toBe(201);
      expect(created.body.tags).toHaveLength(100);
      expect((await api("GET", "/assets?project=space-boys")).body.items).toHaveLength(1);
    });

    test("`PATCH /assets/{id}` nimmt kein `tags`: die Tags ändert nur `PUT /assets/{id}/tags`", async () => {
      const { api } = await setup();
      const { body: asset } = await api("POST", "/assets", {
        project: "space-boys",
        name: "A",
        tags: ["schiff"],
      });
      const patched = await api("PATCH", `/assets/${asset.id}`, { name: "B", tags: [] });
      expect(patched.status).toBe(400);
      expect(patched.body.error.code).toBe("validation_failed");
      expect((await api("GET", `/assets/${asset.id}`)).body).toMatchObject({
        name: "A",
        tags: ["schiff"],
      });
    });

    test("eine Upload-Absicht für ein neues Asset nimmt kein `tags` (nur `POST /assets`)", async () => {
      const { api } = await setup();
      const refused = await api("POST", "/upload-intents", {
        target: { kind: "asset", project: "space-boys", name: "Anker", tags: ["schiff"] },
        path: "anker.png",
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe("validation_failed");
    });
  });

  test("ohne Token 401", async () => {
    const { app } = testApp();
    expect((await app.request("/api/v1/assets")).status).toBe(401);
    expect((await app.request("/api/v1/projects")).status).toBe(401);
  });
});

describe("OpenAPI", () => {
  test("dokumentiert alle Endpunkte", async () => {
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
