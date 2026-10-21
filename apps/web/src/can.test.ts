import type { ProjectRole } from "@kiste/api";
import { expect, test } from "vitest";
import { can, type ProjectAction } from "@/lib/can";

// Von Hand nach F-72, nicht aus `roleAllows` berechnet: Sonst prüfte der Test die Regel mit sich selbst.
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
)("%s darf %s: %s", (role, action, expected) => {
  expect(can({ isAdmin: false, role }, action)).toBe(expected);
});

test("globale Admins dürfen alles, mit und ohne Rolle", () => {
  for (const action of ACTIONS) {
    expect(can({ isAdmin: true, role: undefined }, action)).toBe(true);
    expect(can({ isAdmin: true, role: "viewer" }, action)).toBe(true);
  }
});

test("ohne Rolle nichts (fail closed)", () => {
  for (const action of ACTIONS)
    expect(can({ isAdmin: false, role: undefined }, action)).toBe(false);
});
