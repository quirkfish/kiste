// Projektfarbe (ADR 0029, Abschnitt 3, #388): `createProject` vergibt ohne Angabe die nächste freie Farbe über alle
// Projekte, auch archivierte; `updateProject` ändert sie und schreibt `project.updated` mit `color: { from, to }`.
// Die reine Wahl der Farbe (`nextProjectColor`) steht in `../index.test.ts`, die Migration in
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

/** Die Farben, die `createProject` für diese Namen ohne Angabe vergibt, in der Reihenfolge des Anlegens. */
const createAll = (...names: string[]) => names.map((name) => createProject(db, { name }).color);

describe("createProject", () => {
  test("ohne Angabe die Farben der Reihe nach; ab dem elften beginnt die Palette von vorn", () => {
    const names = Array.from({ length: 12 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);
    // Das elfte Projekt: alle Farben einmal vergeben, also die erste; das zwölfte: die zweite (die erste ist zweimal da).
    expect(createAll(...names)).toEqual([...PROJECT_COLORS, "amber", "teal"]);
    // Gespeichert, nicht nur zurückgegeben.
    expect(listProjects(db).map((p) => [p.name, p.color])).toEqual(
      names.map((name, i) => [name, [...PROJECT_COLORS, "amber", "teal"][i]]),
    );
  });

  test("mit Angabe genau diese Farbe, auch wenn sie schon vergeben ist", () => {
    const first = createProject(db, { name: "A", color: "orchid" });
    const second = createProject(db, { name: "B", color: "orchid" });
    expect([first.color, second.color]).toEqual(["orchid", "orchid"]);
    expect(getProject(db, first.id).color).toBe("orchid");
  });

  test("eine angegebene Farbe zählt für die nächsten: die erste freie der Reihenfolge, sonst kein Wiederholen", () => {
    createProject(db, { name: "A", color: "violet" });
    // Nicht `violet` (vergeben), obwohl sie in der Reihenfolge an dritter Stelle steht.
    expect(createAll("B", "C", "D", "E")).toEqual(["amber", "teal", "cobalt", "rose"]);
  });

  test("archivierte Projekte zählen mit: Eine Farbe wiederholt sich nicht, wenn eines zurückkommt", () => {
    const a = createProject(db, { name: "A" });
    createProject(db, { name: "B" });
    setProjectArchived(db, a.id, true);
    const c = createProject(db, { name: "C" });
    expect([a.color, c.color]).toEqual(["amber", "violet"]);
    setProjectArchived(db, a.id, false);
    expect(listProjects(db).map((p) => p.color)).toEqual(["amber", "teal", "violet"]);
  });

  test("ein Aufruf ohne Wissen von Farben (Name, Slug, Beschreibung) legt weiter an und bekommt eine Farbe", () => {
    // Ein Aufrufer ohne Wissen von Farben (ältere CLI, MCP ohne `color`) legt weiter an: Name, Slug, Beschreibung.
    const project = createProject(db, { name: "Space Boys", slug: "sb", description: "Spiel" });
    expect(project).toMatchObject({ slug: "sb", name: "Space Boys", description: "Spiel" });
    expect(PROJECT_COLORS).toContain(project.color);
  });
});

describe("updateProject", () => {
  test("ändert die Farbe, nur sie; Name, Slug und Beschreibung bleiben", () => {
    const project = createProject(db, { name: "Space Boys", description: "Spiel" });
    const updated = updateProject(db, project.slug, { color: "rose" });
    expect(updated).toMatchObject({
      id: project.id,
      slug: "space-boys",
      name: "Space Boys",
      description: "Spiel",
      color: "rose",
    });
    expect(getProject(db, project.id).color).toBe("rose");
  });

  test("`project.updated` nennt die Farbe als { from, to }, zusammen mit den anderen Feldern", () => {
    const project = createProject(db, { name: "Space Boys", color: "teal" });
    updateProject(db, project.id, { color: "brick" }, audit);
    updateProject(
      db,
      project.id,
      { name: "Space Girls", color: "sky", description: "GEHEIM" },
      audit,
    );
    const [onlyColor, several] = rows();
    expect(onlyColor).toMatchObject({ action: "project.updated", projectId: project.id });
    expect(onlyColor?.details).toEqual({ color: { from: "teal", to: "brick" } });
    expect(several?.details).toEqual({
      name: { from: "Space Boys", to: "Space Girls" },
      color: { from: "brick", to: "sky" },
      description: true,
    });
  });

  test("dieselbe Farbe noch einmal und ein Aufruf ohne Farbe schreiben nichts ins Audit-Log", () => {
    const project = createProject(db, { name: "Space Boys", color: "moss" });
    updateProject(db, project.id, { color: "moss" }, audit);
    updateProject(db, project.id, {}, audit);
    expect(rows()).toEqual([]);
    updateProject(db, project.id, { color: "olive" });
    // Ohne Kontext (Skripte, Tests) schreibt auch eine echte Änderung nichts.
    expect(rows()).toEqual([]);
    expect(getProject(db, project.id).color).toBe("olive");
  });

  test("jede Farbe der Palette lässt sich setzen", () => {
    const project = createProject(db, { name: "Space Boys" });
    const set = PROJECT_COLORS.map(
      (color: ProjectColor) => updateProject(db, project.id, { color }).color,
    );
    expect(set).toEqual([...PROJECT_COLORS]);
  });
});
