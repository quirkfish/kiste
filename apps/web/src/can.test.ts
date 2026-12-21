import type { ProjectRole } from "@quirkfish/kiste-api";
import { expect, test } from "vitest";
import { can, type ProjectAction } from "@/lib/can";

// Written by hand from F-72, not computed from `roleAllows`: otherwise the test would check the rule against itself.
const EXPECTED: Record<ProjectRole, Record<ProjectAction, boolean>> = {
  viewer: { read: true, comment: false, write: false, manage: false },
  commenter: { read: true, comment: true, write: false, manage: false },
  editor: { read: true, comment: true, write: true, manage: false },
  project_admin: { read: true, comment: true, write: true, manage: true },
};
const ACTIONS: ProjectAction[] = ["read", "comment", "write", "manage"];

test.each(
  Object.entries(EXPECTED).flatMap(([role, allowed]) =>
    ACTIONS.map((action) => [role as ProjectRole, action, allowed[action]] as const),
  ),
)("%s may %s: %s", (role, action, expected) => {
  expect(can({ isAdmin: false, role }, action)).toBe(expected);
});

test("global admins may do everything, with and without a role", () => {
  for (const action of ACTIONS) {
    expect(can({ isAdmin: true, role: undefined }, action)).toBe(true);
    expect(can({ isAdmin: true, role: "viewer" }, action)).toBe(true);
  }
});

test("nothing without a role (fail closed)", () => {
  for (const action of ACTIONS)
    expect(can({ isAdmin: false, role: undefined }, action)).toBe(false);
});
