import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

describe("/projects", () => {
  test("anlegen, lesen per ID und Slug, ändern, archivieren", async () => {
    const { api } = testApp();

    const created = await api("POST", "/projects", { name: "Space Boys", description: "Spiel" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      slug: "space-boys",
      name: "Space Boys",
      archivedAt: null,
    });
    const id = created.body.id;

    expect((await api("GET", `/projects/${id}`)).body.slug).toBe("space-boys");
    expect((await api("GET", "/projects/space-boys")).body.id).toBe(id);

    const renamed = await api("PATCH", "/projects/space-boys", { name: "Space Boys 2" });
    expect(renamed.body).toMatchObject({ name: "Space Boys 2", slug: "space-boys" });

    const archived = await api("POST", `/projects/${id}/archive`);
    expect(archived.body.archivedAt).toEqual(expect.any(String));
    expect((await api("GET", "/projects")).body.items).toEqual([]);
    expect((await api("GET", "/projects?archive=archived")).body.items).toHaveLength(1);

    const restored = await api("POST", `/projects/${id}/unarchive`);
    expect(restored.body.archivedAt).toBeNull();
    expect((await api("GET", "/projects")).body.items).toHaveLength(1);
  });

  test("Fehler: unbekannt 404, Slug vergeben 409, ungültig 400", async () => {
    const { api } = testApp();
    await api("POST", "/projects", { name: "A", slug: "a" });

    expect((await api("GET", "/projects/nix")).status).toBe(404);
    const conflict = await api("POST", "/projects", { name: "B", slug: "a" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("conflict");
    expect((await api("POST", "/projects", { name: "" })).status).toBe(400);
    expect((await api("POST", "/projects", { name: "C", slug: "Nicht Gültig" })).status).toBe(400);
    expect((await api("PATCH", "/projects/a", { slug: "b" })).body.slug).toBe("b");
  });
});
