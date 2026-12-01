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
  throw new Error("no error");
};

describe("setMember, listMembers and projectRolesOf", () => {
  test("creates, changes with the previous role and repeats the same role without a change", () => {
    const project = createProject(db, { name: "Moonbase" });
    const anna = addHuman(db, "anna").id;
    const input = { projectId: project.id, userId: anna };

    expect(setMember(db, { ...input, role: "viewer" })).toEqual({ previous: null });
    const created = rows()[0];
    expect(created?.r).toBe("viewer");
    const createdAt = db.select().from(schema.projectMembers).get()?.createdAt;

    expect(setMember(db, { ...input, role: "editor" })).toEqual({ previous: "viewer" });
    expect(setMember(db, { ...input, role: "editor" })).toEqual({ previous: "editor" });
    expect(rows().map((r) => r.r)).toEqual(["editor"]);
    // Changing leaves the time of joining in place.
    expect(db.select().from(schema.projectMembers).get()?.createdAt).toEqual(createdAt);
  });

  test("listMembers names user, role and disabled state by handle, projectRolesOf only the user's rows", () => {
    const space = createProject(db, { name: "Moonbase" });
    const other = createProject(db, { name: "Other" });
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
    expect(listMembers(db, "unknown")).toEqual([]);

    expect(projectRolesOf(db, anna)).toEqual(
      new Map([
        [space.id, "commenter"],
        [other.id, "editor"],
      ]),
    );
    expect(projectRolesOf(db, gone)).toEqual(new Map([[space.id, "viewer"]]));
    expect(projectRolesOf(db, addHuman(db, "new").id)).toEqual(new Map());
  });

  test("an unknown project and an unknown user are not_found", () => {
    const project = createProject(db, { name: "Moonbase" });
    const anna = addHuman(db, "anna").id;
    expect(
      error(() => setMember(db, { projectId: "nope", userId: anna, role: "viewer" })),
    ).toMatchObject({
      code: "not_found",
      message: "Project not found",
    });
    expect(
      error(() => setMember(db, { projectId: project.id, userId: "nope", role: "viewer" })),
    ).toMatchObject({
      code: "not_found",
      message: "User not found",
    });
    expect(rows()).toEqual([]);
  });

  test("an agent and an invalid role are invalid", () => {
    const project = createProject(db, { name: "Moonbase" });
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

  test("global admins and disabled humans may be members", () => {
    const project = createProject(db, { name: "Moonbase" });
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

  test("in a transaction of the caller: a later error rolls back the membership too", () => {
    const project = createProject(db, { name: "Moonbase" });
    const anna = addHuman(db, "anna").id;
    expect(() =>
      db.transaction((tx) => {
        setMember(tx, { projectId: project.id, userId: anna, role: "editor" });
        throw new Error("invitation fails");
      }),
    ).toThrow("invitation fails");
    expect(rows()).toEqual([]);
  });
});

describe("last project admin", () => {
  const LAST = { code: "conflict", reason: "last_project_admin" };

  test("the only project admin can be neither demoted nor removed, nothing changes", () => {
    const project = createProject(db, { name: "Moonbase" });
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
      message: "The project needs at least one project admin; make someone else one first",
    });
    expect(rows()).toEqual(before);
    // The same role again is not a demotion.
    expect(setMember(db, { projectId: project.id, userId: boss, role: "project_admin" })).toEqual({
      previous: "project_admin",
    });
  });

  test("with a second project admin both ways work, then the remaining one is protected", () => {
    const project = createProject(db, { name: "Moonbase" });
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

  test("a project without a project admin allows any change", () => {
    const project = createProject(db, { name: "Moonbase" });
    const anna = addHuman(db, "anna").id;
    setMember(db, { projectId: project.id, userId: anna, role: "editor" });
    expect(setMember(db, { projectId: project.id, userId: anna, role: "viewer" })).toEqual({
      previous: "editor",
    });
    expect(removeMember(db, project.id, anna)).toEqual({ role: "viewer" });
    expect(rows()).toEqual([]);
  });

  test("two projects do not affect each other", () => {
    const one = createProject(db, { name: "One" });
    const two = createProject(db, { name: "Two" });
    const a = addHuman(db, "a").id;
    const b = addHuman(db, "b").id;
    setMember(db, { projectId: one.id, userId: a, role: "project_admin" });
    setMember(db, { projectId: two.id, userId: a, role: "project_admin" });
    setMember(db, { projectId: two.id, userId: b, role: "project_admin" });

    // Project Two has two, One only a.
    expect(removeMember(db, two.id, a)).toEqual({ role: "project_admin" });
    expect(error(() => removeMember(db, one.id, a))).toMatchObject(LAST);
    expect(error(() => removeMember(db, two.id, b))).toMatchObject(LAST);
  });

  test("only active humans count: a disabled one can always go, a single active one next to it stays protected", () => {
    const project = createProject(db, { name: "Moonbase" });
    const active = addHuman(db, "active").id;
    const gone = addHuman(db, "gone", { disabled: true }).id;
    setMember(db, { projectId: project.id, userId: active, role: "project_admin" });
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });

    // The disabled one does not count: the active one is the only one and protected, although two rows have the role.
    expect(
      error(() => setMember(db, { projectId: project.id, userId: active, role: "viewer" })),
    ).toMatchObject(LAST);
    expect(error(() => removeMember(db, project.id, active))).toMatchObject(LAST);
    // Demoting and removing the disabled one works, even if it were the only row with the role.
    expect(setMember(db, { projectId: project.id, userId: gone, role: "viewer" })).toEqual({
      previous: "project_admin",
    });
    setMember(db, { projectId: project.id, userId: gone, role: "project_admin" });
    expect(removeMember(db, project.id, gone)).toEqual({ role: "project_admin" });
  });

  test("a disabled only project admin can be removed and demoted (cleanup)", () => {
    const project = createProject(db, { name: "Moonbase" });
    const gone = addHuman(db, "gone", { disabled: true }).id;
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
  test("returns the removed role; for a non-member undefined without an error", () => {
    const project = createProject(db, { name: "Moonbase" });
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

  test("in a transaction of the caller: a later error rolls back the removal", () => {
    const project = createProject(db, { name: "Moonbase" });
    const anna = addHuman(db, "anna").id;
    setMember(db, { projectId: project.id, userId: anna, role: "editor" });
    expect(() =>
      db.transaction((tx) => {
        removeMember(tx, project.id, anna);
        throw new Error("later");
      }),
    ).toThrow("later");
    expect(rows().map((r) => r.r)).toEqual(["editor"]);
  });
});

describe("addMember and changeMemberRole (members API)", () => {
  test("addMember: only visible users, otherwise the same not_found; already a member already_member; agent invalid", () => {
    const space = createProject(db, { name: "Moonbase" });
    const other = createProject(db, { name: "Other" });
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
    for (const userId of [zed, gone, "does-not-exist"]) {
      expect(error(() => addMember(db, input(userId), view))).toMatchObject({
        code: "not_found",
        message: "User not found",
      });
    }
    expect(addMember(db, input(zed), { kind: "all" }).role).toBe("editor");
    const bot = createAgent(db, { handle: "bot", name: "Bot" }).id;
    expect(error(() => addMember(db, input(bot), { kind: "all" })).code).toBe("invalid");
    expect(getMember(db, space.id, gone)).toBeUndefined();
  });

  test("changeMemberRole: returns the previous role, non-member not_found, last project admin protected", () => {
    const space = createProject(db, { name: "Moonbase" });
    const pia = addHuman(db, "pia").id;
    const tom = addHuman(db, "tom").id;
    setMember(db, { projectId: space.id, userId: pia, role: "project_admin" });
    const change = (userId: string, role: ProjectRole) =>
      changeMemberRole(db, { projectId: space.id, userId, role });

    expect(error(() => change(tom, "viewer"))).toMatchObject({
      code: "not_found",
      message: "Member not found",
    });
    expect(getMember(db, space.id, tom)).toBeUndefined();
    expect(error(() => change(pia, "editor"))).toMatchObject({ reason: "last_project_admin" });
    setMember(db, { projectId: space.id, userId: tom, role: "viewer" });
    const { previous, member } = change(tom, "commenter");
    expect([previous, member.role]).toEqual(["viewer", "commenter"]);
    expect(change(tom, "commenter").previous).toBe("commenter");
  });
});
