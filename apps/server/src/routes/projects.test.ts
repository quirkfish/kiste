import { PROJECT_ROLES } from "@kiste/core";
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

  describe("role: die wirksame Rolle des Anfragenden (ADR 0016)", () => {
    test("Mitglied: seine Rolle, in jeder der vier Rollen, in Liste und Einzelabruf", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      for (const role of PROJECT_ROLES) {
        const member = t.user(`m-${role}`, { projects: { a: role } });
        const list = await member.request("GET", "/projects");
        expect(list.body.items.map((p: { role: string }) => p.role)).toEqual([role]);
        expect((await member.request("GET", "/projects/a")).body.role).toBe(role);
      }
    });

    test("globaler Admin (Session) und Admin-Token: Projekt-Admin, auch ohne Mitgliedschaft", async () => {
      const t = testApp();
      const created = await t.api("POST", "/projects", { name: "A", slug: "a" });
      expect(created.body.role).toBe("project_admin");
      expect((await t.api("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await t.api("GET", "/projects/a")).body.role).toBe("project_admin");
      expect((await t.api("PATCH", "/projects/a", { name: "A2" })).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await t.api("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");

      const admin = t.user("chefin", { isAdmin: true });
      expect((await admin.request("GET", "/projects")).body.items[0].role).toBe("project_admin");
      expect((await admin.request("GET", "/projects/a")).body.role).toBe("project_admin");
    });

    test("Projekt-Admin per Session: Ändern, Archivieren und Wiederherstellen tragen seine Rolle", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      expect((await lead.request("PATCH", "/projects/a", { name: "A2" })).body.role).toBe(
        "project_admin",
      );
      expect((await lead.request("POST", "/projects/a/archive")).body.role).toBe("project_admin");
      expect((await lead.request("POST", "/projects/a/unarchive")).body.role).toBe("project_admin");
    });

    test("Agent-Token: Bearbeiter in jedem erreichbaren Projekt", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const bot = t.token(t.agent("bot").id);
      const list = await bot.request("GET", "/projects");
      expect(list.body.items.map((p: { role: string }) => p.role)).toEqual(["editor", "editor"]);
      expect((await bot.request("GET", "/projects/b")).body.role).toBe("editor");
    });

    test("persönliches Token eines Projekt-Admins: höchstens Bearbeiter (Obergrenze), Scopes verengen nicht", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      const lead = t.user("lead", { projects: { a: "project_admin" } });
      const personal = t.token(lead.id);
      expect((await personal.request("GET", "/projects")).body.items[0].role).toBe("editor");
      expect((await personal.request("GET", "/projects/a")).body.role).toBe("editor");

      const readOnly = t.token(lead.id, { scopes: ["read"] });
      expect((await readOnly.request("GET", "/projects/a")).body.role).toBe("editor");

      // Ein Betrachter bleibt mit seinem Token Betrachter; die Obergrenze hebt nichts an.
      const viewer = t.user("viewer", { projects: { a: "viewer" } });
      expect((await t.token(viewer.id).request("GET", "/projects/a")).body.role).toBe("viewer");
    });

    test("ohne Mitgliedschaft: leere Liste und 404 am fremden Projekt, auch per Token", async () => {
      const t = testApp();
      await t.api("POST", "/projects", { name: "A", slug: "a" });
      await t.api("POST", "/projects", { name: "B", slug: "b" });
      const outsider = t.user("draussen");
      expect((await outsider.request("GET", "/projects")).body.items).toEqual([]);
      const foreign = await outsider.request("GET", "/projects/a");
      expect(foreign.status).toBe(404);
      expect(foreign.body).not.toHaveProperty("role");

      const member = t.user("drinnen", { projects: { a: "viewer" } });
      expect((await member.request("GET", "/projects")).body.items).toEqual([
        expect.objectContaining({ slug: "a", role: "viewer" }),
      ]);
      expect((await member.request("GET", "/projects/b")).status).toBe(404);
      expect((await t.token(member.id).request("GET", "/projects/b")).status).toBe(404);
    });
  });
});
