// Project color (ADR 0029, section 3): `createProject` assigns the next free color across all projects, archived ones
// included, if none is given; `updateProject` changes it and writes `project.updated` with `color: { from, to }`. The
// pure choice of the color (`nextProjectColor`) is tested in `../index.test.ts`, the migration in
// `project-color-migration.test.ts`.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { type AuditContext, PROJECT_COLORS, type ProjectColor } from "../index.ts";
import {
  createProject,
  type Db,
  getProject,
  listProjects,
  openDb,
  schema,
  setProjectArchived,
  updateProject,
} from "./index.ts";

const audit: AuditContext = {
  auth: "admin",
  actorId: null,
  tokenId: null,
  via: "direct",
  requestId: "req-388",
};

let db: Db;
const rows = () => db.select().from(schema.auditEvents).orderBy(asc(schema.auditEvents.id)).all();

beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-project-color-")), "data"));
});

/** The colors `createProject` assigns to these names without a given color, in creation order. */
const createAll = (...names: string[]) => names.map((name) => createProject(db, { name }).color);

describe("createProject", () => {
  test("without a value the colors in order; from the eleventh on the palette starts over", () => {
    const names = Array.from({ length: 12 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);
    // The eleventh project: every color assigned once, so the first; the twelfth: the second (the first is there twice).
    expect(createAll(...names)).toEqual([...PROJECT_COLORS, "amber", "teal"]);
    // Stored, not just returned.
    expect(listProjects(db).map((p) => [p.name, p.color])).toEqual(
      names.map((name, i) => [name, [...PROJECT_COLORS, "amber", "teal"][i]]),
    );
  });

  test("with a value exactly that color, even if it is already taken", () => {
    const first = createProject(db, { name: "A", color: "orchid" });
    const second = createProject(db, { name: "B", color: "orchid" });
    expect([first.color, second.color]).toEqual(["orchid", "orchid"]);
    expect(getProject(db, first.id).color).toBe("orchid");
  });

  test("a given color counts for the next ones: the first free one in order, otherwise no repetition", () => {
    createProject(db, { name: "A", color: "violet" });
    // Not `violet` (taken), although it is third in the order.
    expect(createAll("B", "C", "D", "E")).toEqual(["amber", "teal", "cobalt", "rose"]);
  });

  test("archived projects count: a color does not repeat when one comes back", () => {
    const a = createProject(db, { name: "A" });
    createProject(db, { name: "B" });
    setProjectArchived(db, a.id, true);
    const c = createProject(db, { name: "C" });
    expect([a.color, c.color]).toEqual(["amber", "violet"]);
    setProjectArchived(db, a.id, false);
    expect(listProjects(db).map((p) => p.color)).toEqual(["amber", "teal", "violet"]);
  });

  test("a call that knows nothing about colors (name, slug, description) still creates and gets a color", () => {
    // A caller without knowledge of colors (older CLI, MCP without `color`) still creates: name, slug, description.
    const project = createProject(db, { name: "Moonbase", slug: "sb", description: "Game" });
    expect(project).toMatchObject({ slug: "sb", name: "Moonbase", description: "Game" });
    expect(PROJECT_COLORS).toContain(project.color);
  });
});

describe("updateProject", () => {
  test("changes the color, only it; name, slug and description stay", () => {
    const project = createProject(db, { name: "Moonbase", description: "Game" });
    const updated = updateProject(db, project.slug, { color: "rose" });
    expect(updated).toMatchObject({
      id: project.id,
      slug: "moonbase",
      name: "Moonbase",
      description: "Game",
      color: "rose",
    });
    expect(getProject(db, project.id).color).toBe("rose");
  });

  test("`project.updated` names the color as { from, to }, together with the other fields", () => {
    const project = createProject(db, { name: "Moonbase", color: "teal" });
    updateProject(db, project.id, { color: "brick" }, audit);
    updateProject(
      db,
      project.id,
      { name: "Star Base", color: "sky", description: "SECRET" },
      audit,
    );
    const [onlyColor, several] = rows();
    expect(onlyColor).toMatchObject({ action: "project.updated", projectId: project.id });
    expect(onlyColor?.details).toEqual({ color: { from: "teal", to: "brick" } });
    expect(several?.details).toEqual({
      name: { from: "Moonbase", to: "Star Base" },
      color: { from: "brick", to: "sky" },
      description: true,
    });
  });

  test("the same color again and a call without a color write nothing to the audit log", () => {
    const project = createProject(db, { name: "Moonbase", color: "moss" });
    updateProject(db, project.id, { color: "moss" }, audit);
    updateProject(db, project.id, {}, audit);
    expect(rows()).toEqual([]);
    updateProject(db, project.id, { color: "olive" });
    // Without a context (scripts, tests) even a real change writes nothing.
    expect(rows()).toEqual([]);
    expect(getProject(db, project.id).color).toBe("olive");
  });

  test("every color of the palette can be set", () => {
    const project = createProject(db, { name: "Moonbase" });
    const set = PROJECT_COLORS.map(
      (color: ProjectColor) => updateProject(db, project.id, { color }).color,
    );
    expect(set).toEqual([...PROJECT_COLORS]);
  });
});
