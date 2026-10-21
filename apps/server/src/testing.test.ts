import { describe, expect, test } from "vitest";
import { testApp } from "./testing.ts";

/** App mit dem Projekt Space Boys; `memberships` liest die Zeilen in `project_members` direkt. */
async function setup() {
  const t = testApp();
  const { body: project } = await t.api<{ id: string; slug: string }>("POST", "/projects", {
    name: "Space Boys",
  });
  const memberships = (userId: string) =>
    t.db.$client
      .prepare("SELECT project_id AS projectId, role FROM project_members WHERE user_id = ?")
      .all(userId);
  return { t, project, memberships };
}

describe("testApp().user mit Projekten", () => {
  test("projects legt die Mitgliedschaft mit der Rolle an, mit Slug wie mit ID", async () => {
    const { t, project, memberships } = await setup();
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const bert = t.user("bert", { projects: { [project.id]: "commenter" } });

    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "editor" }]);
    expect(memberships(bert.id)).toEqual([{ projectId: project.id, role: "commenter" }]);
  });

  test("ohne projects entsteht keine Mitgliedschaft", async () => {
    const { t, memberships } = await setup();
    const anna = t.user("anna");
    const root = t.user("root", { isAdmin: true });

    expect(memberships(anna.id)).toEqual([]);
    expect(memberships(root.id)).toEqual([]);
  });

  test("ein unbekanntes Projekt wirft und legt keinen Benutzer an", async () => {
    const { t } = await setup();
    expect(() => t.user("anna", { projects: { nope: "editor" } })).toThrow(
      /Projekt „nope“ gibt es nicht/,
    );
    expect(t.db.$client.prepare("SELECT handle FROM users WHERE handle = 'anna'").all()).toEqual(
      [],
    );
  });

  test("ein Agent mit projects wirft", async () => {
    const { t } = await setup();
    expect(() =>
      t.user("comfy-bot", { kind: "agent", projects: { "space-boys": "editor" } }),
    ).toThrow(/Agenten sind keine Projektmitglieder/);
  });
});

describe("testApp().join", () => {
  test("setzt die Rolle und ändert sie beim zweiten Aufruf", async () => {
    const { t, project, memberships } = await setup();
    const anna = t.user("anna");

    t.join(anna, "space-boys", "viewer");
    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "viewer" }]);
    t.join(anna.id, project.id, "project_admin");
    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "project_admin" }]);
  });

  test("ein unbekanntes Projekt und ein Agent werfen", async () => {
    const { t } = await setup();
    const anna = t.user("anna");
    const bot = t.user("comfy-bot", { kind: "agent" });

    expect(() => t.join(anna, "nope", "editor")).toThrow(/Projekt „nope“ gibt es nicht/);
    expect(() => t.join(bot, "space-boys", "editor")).toThrow(/Agenten sind keine Mitglieder/);
  });
});
