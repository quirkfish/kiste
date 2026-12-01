import { describe, expect, test } from "vitest";
import { testApp } from "./testing.ts";

/** App with the project Moonbase; `memberships` reads the rows in `project_members` directly. */
async function setup() {
  const t = testApp();
  const { body: project } = await t.api<{ id: string; slug: string }>("POST", "/projects", {
    name: "Moonbase",
  });
  const memberships = (userId: string) =>
    t.db.$client
      .prepare("SELECT project_id AS projectId, role FROM project_members WHERE user_id = ?")
      .all(userId);
  return { t, project, memberships };
}

describe("testApp().user with projects", () => {
  test("projects creates the membership with the role, by slug as by ID", async () => {
    const { t, project, memberships } = await setup();
    const anna = t.user("anna", { projects: { moonbase: "editor" } });
    const bert = t.user("bert", { projects: { [project.id]: "commenter" } });

    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "editor" }]);
    expect(memberships(bert.id)).toEqual([{ projectId: project.id, role: "commenter" }]);
  });

  test("without projects no membership is created", async () => {
    const { t, memberships } = await setup();
    const anna = t.user("anna");
    const root = t.user("root", { isAdmin: true });

    expect(memberships(anna.id)).toEqual([]);
    expect(memberships(root.id)).toEqual([]);
  });

  test("an unknown project throws and creates no user", async () => {
    const { t } = await setup();
    expect(() => t.user("anna", { projects: { nope: "editor" } })).toThrow(
      /project "nope" does not exist/,
    );
    expect(t.db.$client.prepare("SELECT handle FROM users WHERE handle = 'anna'").all()).toEqual(
      [],
    );
  });

  test("an agent with projects throws", async () => {
    const { t } = await setup();
    expect(() => t.user("comfy-bot", { kind: "agent", projects: { moonbase: "editor" } })).toThrow(
      /agents are not project members/,
    );
  });
});

describe("testApp().join", () => {
  test("sets the role and changes it on the second call", async () => {
    const { t, project, memberships } = await setup();
    const anna = t.user("anna");

    t.join(anna, "moonbase", "viewer");
    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "viewer" }]);
    t.join(anna.id, project.id, "project_admin");
    expect(memberships(anna.id)).toEqual([{ projectId: project.id, role: "project_admin" }]);
  });

  test("an unknown project and an agent throw", async () => {
    const { t } = await setup();
    const anna = t.user("anna");
    const bot = t.user("comfy-bot", { kind: "agent" });

    expect(() => t.join(anna, "nope", "editor")).toThrow(/project "nope" does not exist/);
    expect(() => t.join(bot, "moonbase", "editor")).toThrow(/agents are not members/);
  });
});
