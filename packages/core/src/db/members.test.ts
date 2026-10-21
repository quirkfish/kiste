import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { addHuman } from "../../test/humans.ts";
import type { DomainError, ProjectRole } from "../index.ts";
import {
  addMember,
  changeMemberRole,
  createAgent,
  createProject,
  type Db,
  getMember,
  listMembers,
  openDb,
  projectRolesOf,
  removeMember,
  schema,
  setMember,
} from "./index.ts";

let db: Db;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-members-")), "data"));
});

const rows = () =>
  db
    .select({
      p: schema.projectMembers.projectId,
      u: schema.projectMembers.userId,
      r: schema.projectMembers.role,
    })
    .from(schema.projectMembers)
    .all()
    .sort((a, b) => `${a.p}${a.u}`.localeCompare(`${b.p}${b.u}`));

const error = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as DomainError;
  }
  throw new Error("kein Fehler");
};

describe("setMember, listMembers und projectRolesOf", () => {
  test("legt an, ändert mit der vorherigen Rolle und wiederholt dieselbe Rolle ohne Änderung", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    const input = { projectId: project.id, userId: anna };

    expect(setMember(db, { ...input, role: "viewer" })).toEqual({ previous: null });
    const created = rows()[0];
    expect(created?.r).toBe("viewer");
    const createdAt = db.select().from(schema.projectMembers).get()?.createdAt;

    expect(setMember(db, { ...input, role: "editor" })).toEqual({ previous: "viewer" });
    expect(setMember(db, { ...input, role: "editor" })).toEqual({ previous: "editor" });
    expect(rows().map((r) => r.r)).toEqual(["editor"]);
    // Ändern lässt den Eintrittszeitpunkt stehen.
    expect(db.select().from(schema.projectMembers).get()?.createdAt).toEqual(createdAt);
  });

  test("listMembers nennt Benutzer, Rolle und Deaktivierung nach Handle, projectRolesOf nur die Zeilen des Benutzers", () => {
    const space = createProject(db, { name: "Space Boys" });
    const other = createProject(db, { name: "Andere" });
    const zoe = addHuman(db, "zoe").id;
    const anna = addHuman(db, "anna").id;
    const gone = addHuman(db, "max", { disabled: true }).id;
    setMember(db, { projectId: space.id, userId: zoe, role: "project_admin" });
    setMember(db, { projectId: space.id, userId: anna, role: "commenter" });
    setMember(db, { projectId: space.id, userId: gone, role: "viewer" });
    setMember(db, { projectId: other.id, userId: anna, role: "editor" });

    const members = listMembers(db, space.id);
    expect(members.map((m) => [m.user.handle, m.role, m.disabledAt !== null])).toEqual([
      ["anna", "commenter", false],
      ["max", "viewer", true],
      ["zoe", "project_admin", false],
    ]);
    expect(members[0]).toMatchObject({
      user: { id: anna, handle: "anna", name: "anna", kind: "human" },
      createdAt: expect.any(Date),
    });
    expect(listMembers(db, "unbekannt")).toEqual([]);

    expect(projectRolesOf(db, anna)).toEqual(
      new Map([
        [space.id, "commenter"],
        [other.id, "editor"],
      ]),
    );
    expect(projectRolesOf(db, gone)).toEqual(new Map([[space.id, "viewer"]]));
    expect(projectRolesOf(db, addHuman(db, "neu").id)).toEqual(new Map());
  });

  test("ein unbekanntes Projekt und ein unbekannter Benutzer sind not_found", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    expect(
      error(() => setMember(db, { projectId: "nope", userId: anna, role: "viewer" })),
    ).toMatchObject({
      code: "not_found",
      message: "Projekt nicht gefunden",
    });
    expect(
      error(() => setMember(db, { projectId: project.id, userId: "nope", role: "viewer" })),
    ).toMatchObject({
      code: "not_found",
      message: "Benutzer nicht gefunden",
    });
    expect(rows()).toEqual([]);
  });

  test("ein Agent und eine ungültige Rolle sind invalid", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    const bot = createAgent(db, { handle: "comfy-bot", name: "Comfy" });
    expect(
      error(() => setMember(db, { projectId: project.id, userId: bot.id, role: "viewer" })).code,
    ).toBe("invalid");
    const bad = error(() =>
      setMember(db, { projectId: project.id, userId: anna, role: "owner" as ProjectRole }),
    );
    expect(bad.code).toBe("invalid");
    expect(rows()).toEqual([]);
  });

  test("globale Admins und deaktivierte Menschen dürfen Mitglied sein", () => {
    const project = createProject(db, { name: "Space Boys" });
    const root = addHuman(db, "root", { isAdmin: true }).id;
    const gone = addHuman(db, "gone", { disabled: true }).id;
    expect(setMember(db, { projectId: project.id, userId: root, role: "viewer" })).toEqual({
      previous: null,
    });
    expect(setMember(db, { projectId: project.id, userId: gone, role: "editor" })).toEqual({
      previous: null,
    });
    expect(rows()).toHaveLength(2);
  });

  test("in einer Transaktion des Aufrufers: ein späterer Fehler nimmt die Mitgliedschaft mit zurück", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    expect(() =>
      db.transaction((tx) => {
        setMember(tx, { projectId: project.id, userId: anna, role: "editor" });
        throw new Error("Einladung scheitert");
      }),
    ).toThrow("Einladung scheitert");
    expect(rows()).toEqual([]);
  });
});

describe("letzter Projekt-Admin", () => {
  const LAST = { code: "conflict", reason: "last_project_admin" };

  test("der einzige Projekt-Admin lässt sich weder herabstufen noch entfernen, nichts ändert sich", () => {
    const project = createProject(db, { name: "Space Boys" });
    const boss = addHuman(db, "boss").id;
    const anna = addHuman(db, "anna").id;
    setMember(db, { projectId: project.id, userId: boss, role: "project_admin" });
    setMember(db, { projectId: project.id, userId: anna, role: "editor" });
    const before = rows();

    expect(
      error(() => setMember(db, { projectId: project.id, userId: boss, role: "editor" })),
    ).toMatchObject(LAST);
    expect(error(() => removeMember(db, project.id, boss))).toMatchObject({
      ...LAST,
      message:
        "Das Projekt braucht mindestens einen Projekt-Admin; erst jemand anderen dazu machen",
    });
    expect(rows()).toEqual(before);
    // Dieselbe Rolle noch einmal ist keine Herabstufung.
    expect(setMember(db, { projectId: project.id, userId: boss, role: "project_admin" })).toEqual({
      previous: "project_admin",
    });
  });

  test("mit einem zweiten Projekt-Admin gehen beide Wege, dann ist der verbliebene geschützt", () => {
    const project = createProject(db, { name: "Space Boys" });
    const a = addHuman(db, "a").id;
    const b = addHuman(db, "b").id;
    setMember(db, { projectId: project.id, userId: a, role: "project_admin" });
    setMember(db, { projectId: project.id, userId: b, role: "project_admin" });

    expect(setMember(db, { projectId: project.id, userId: a, role: "viewer" })).toEqual({
      previous: "project_admin",
    });
    expect(error(() => removeMember(db, project.id, b))).toMatchObject(LAST);
    setMember(db, { projectId: project.id, userId: a, role: "project_admin" });
    expect(removeMember(db, project.id, b)).toEqual({ role: "project_admin" });
    expect(rows().map((r) => [r.u === a, r.r])).toEqual([[true, "project_admin"]]);
  });

  test("ein Projekt ohne Projekt-Admin lässt jede Änderung zu", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    setMember(db, { projectId: project.id, userId: anna, role: "editor" });
    expect(setMember(db, { projectId: project.id, userId: anna, role: "viewer" })).toEqual({
      previous: "editor",
    });
    expect(removeMember(db, project.id, anna)).toEqual({ role: "viewer" });
    expect(rows()).toEqual([]);
  });

  test("zwei Projekte beeinflussen einander nicht", () => {
    const one = createProject(db, { name: "Eins" });
    const two = createProject(db, { name: "Zwei" });
    const a = addHuman(db, "a").id;
    const b = addHuman(db, "b").id;
    setMember(db, { projectId: one.id, userId: a, role: "project_admin" });
    setMember(db, { projectId: two.id, userId: a, role: "project_admin" });
    setMember(db, { projectId: two.id, userId: b, role: "project_admin" });

    // In Projekt Zwei gibt es zwei, in Eins nur a.
    expect(removeMember(db, two.id, a)).toEqual({ role: "project_admin" });
    expect(error(() => removeMember(db, one.id, a))).toMatchObject(LAST);
    expect(error(() => removeMember(db, two.id, b))).toMatchObject(LAST);
  });

  test("gezählt werden nur aktive Menschen: ein Deaktivierter geht immer, ein einziger aktiver neben ihm bleibt geschützt", () => {
    const project = createProject(db, { name: "Space Boys" });
    const active = addHuman(db, "aktiv").id;
    const gone = addHuman(db, "weg", { disabled: true }).id;
    setMember(db, { projectId: project.id, userId: active, role: "project_admin" });
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });

    // Der Deaktivierte zählt nicht mit: Der Aktive ist der einzige und geschützt, obwohl zwei Zeilen die Rolle haben.
    expect(
      error(() => setMember(db, { projectId: project.id, userId: active, role: "viewer" })),
    ).toMatchObject(LAST);
    expect(error(() => removeMember(db, project.id, active))).toMatchObject(LAST);
    // Den Deaktivierten herabstufen und entfernen geht, auch wenn er die einzige Zeile mit der Rolle wäre.
    expect(setMember(db, { projectId: project.id, userId: gone, role: "viewer" })).toEqual({
      previous: "project_admin",
    });
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });
    expect(removeMember(db, project.id, gone)).toEqual({ role: "project_admin" });
  });

  test("ein deaktivierter einziger Projekt-Admin lässt sich entfernen und herabstufen (Aufräumen)", () => {
    const project = createProject(db, { name: "Space Boys" });
    const gone = addHuman(db, "weg", { disabled: true }).id;
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });
    expect(setMember(db, { projectId: project.id, userId: gone, role: "editor" })).toEqual({
      previous: "project_admin",
    });
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });
    expect(removeMember(db, project.id, gone)).toEqual({ role: "project_admin" });
    expect(rows()).toEqual([]);
  });
});

describe("removeMember", () => {
  test("liefert die entfernte Rolle; für ein Nicht-Mitglied undefined ohne Fehler", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    const bert = addHuman(db, "bert").id;
    setMember(db, { projectId: project.id, userId: anna, role: "commenter" });

    expect(removeMember(db, project.id, bert)).toBeUndefined();
    expect(removeMember(db, "nope", anna)).toBeUndefined();
    expect(rows()).toHaveLength(1);
    expect(removeMember(db, project.id, anna)).toEqual({ role: "commenter" });
    expect(removeMember(db, project.id, anna)).toBeUndefined();
    expect(rows()).toEqual([]);
  });

  test("in einer Transaktion des Aufrufers: ein späterer Fehler nimmt das Entfernen zurück", () => {
    const project = createProject(db, { name: "Space Boys" });
    const anna = addHuman(db, "anna").id;
    setMember(db, { projectId: project.id, userId: anna, role: "editor" });
    expect(() =>
      db.transaction((tx) => {
        removeMember(tx, project.id, anna);
        throw new Error("später");
      }),
    ).toThrow("später");
    expect(rows().map((r) => r.r)).toEqual(["editor"]);
  });
});

describe("addMember und changeMemberRole (Mitglieder-API, #186)", () => {
  test("addMember: nur Sichtbare, sonst dieselbe not_found; schon Mitglied already_member; Agent invalid", () => {
    const space = createProject(db, { name: "Space Boys" });
    const other = createProject(db, { name: "Andere" });
    const pia = addHuman(db, "pia").id;
    const tom = addHuman(db, "tom").id;
    const zed = addHuman(db, "zed").id;
    const gone = addHuman(db, "max", { disabled: true }).id;
    setMember(db, { projectId: other.id, userId: tom, role: "viewer" });
    setMember(db, { projectId: other.id, userId: gone, role: "viewer" });
    const view = { kind: "members", projectIds: [space.id, other.id], selfId: pia } as const;
    const input = (userId: string) => ({ projectId: space.id, userId, role: "editor" as const });

    const member = addMember(db, input(tom), view);
    expect(member).toMatchObject({ user: { id: tom, handle: "tom" }, role: "editor" });
    expect(getMember(db, space.id, tom)).toEqual(member);
    expect(error(() => addMember(db, input(tom), view))).toMatchObject({
      code: "conflict",
      reason: "already_member",
    });
    for (const userId of [zed, gone, "gibts-nicht"]) {
      expect(error(() => addMember(db, input(userId), view))).toMatchObject({
        code: "not_found",
        message: "Benutzer nicht gefunden",
      });
    }
    expect(addMember(db, input(zed), { kind: "all" }).role).toBe("editor");
    const bot = createAgent(db, { handle: "bot", name: "Bot" }).id;
    expect(error(() => addMember(db, input(bot), { kind: "all" })).code).toBe("invalid");
    expect(getMember(db, space.id, gone)).toBeUndefined();
  });

  test("changeMemberRole: liefert die vorherige Rolle, Nicht-Mitglied not_found, letzter Projekt-Admin geschützt", () => {
    const space = createProject(db, { name: "Space Boys" });
    const pia = addHuman(db, "pia").id;
    const tom = addHuman(db, "tom").id;
    setMember(db, { projectId: space.id, userId: pia, role: "project_admin" });
    const change = (userId: string, role: ProjectRole) =>
      changeMemberRole(db, { projectId: space.id, userId, role });

    expect(error(() => change(tom, "viewer"))).toMatchObject({
      code: "not_found",
      message: "Mitglied nicht gefunden",
    });
    expect(getMember(db, space.id, tom)).toBeUndefined();
    expect(error(() => change(pia, "editor"))).toMatchObject({ reason: "last_project_admin" });
    setMember(db, { projectId: space.id, userId: tom, role: "viewer" });
    const { previous, member } = change(tom, "commenter");
    expect([previous, member.role]).toEqual(["viewer", "commenter"]);
    expect(change(tom, "commenter").previous).toBe("commenter");
  });
});
