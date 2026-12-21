import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  PROJECT_ROLES,
  type ProjectRole,
  roleAllows,
  roleAtLeast,
  TOKEN_SCOPES,
  type TokenScope,
} from "./index.ts";
import { minRole } from "./roles.ts";

describe("roleAllows", () => {
  // Written out, not computed from the ladder, so a wrong mapping shows up.
  const TABLE: Record<ProjectRole, Record<TokenScope, boolean>> = {
    viewer: { read: true, comment: false, write: false, verdict: false },
    commenter: { read: true, comment: true, write: false, verdict: false },
    editor: { read: true, comment: true, write: true, verdict: true },
    project_admin: { read: true, comment: true, write: true, verdict: true },
  };

  test.each(PROJECT_ROLES.flatMap((role) => TOKEN_SCOPES.map((scope) => [role, scope] as const)))(
    "%s and scope %s",
    (role, scope) => {
      expect(roleAllows(role, scope)).toBe(TABLE[role][scope]);
    },
  );

  test("higher roles may use any scope a lower role may use", () => {
    for (const scope of TOKEN_SCOPES) {
      PROJECT_ROLES.forEach((role, i) => {
        if (roleAllows(role, scope)) {
          for (const higher of PROJECT_ROLES.slice(i)) expect(roleAllows(higher, scope)).toBe(true);
        }
      });
    }
  });
});

test("roleAtLeast orders PROJECT_ROLES without gaps", () => {
  PROJECT_ROLES.forEach((role, i) => {
    PROJECT_ROLES.forEach((min, j) => {
      expect(roleAtLeast(role, min), `${role} >= ${min}`).toBe(i >= j);
    });
  });
});

describe("minRole", () => {
  const subsets: TokenScope[][] = [
    [],
    ["read"],
    ["comment"],
    ["write"],
    ["read", "comment"],
    ["read", "write"],
    ["comment", "write"],
    ["read", "comment", "write"],
    ["verdict"],
    ["read", "verdict"],
    ["comment", "verdict"],
    ["write", "verdict"],
    ["read", "comment", "verdict"],
    ["read", "write", "verdict"],
    ["comment", "write", "verdict"],
    ["read", "comment", "write", "verdict"],
  ];

  test("returns the lowest role with all scopes for every subset of scopes, including the empty one", () => {
    expect(subsets).toHaveLength(2 ** TOKEN_SCOPES.length);
    for (const scopes of subsets) {
      const expected = PROJECT_ROLES.find((role) => scopes.every((s) => roleAllows(role, s)));
      expect(minRole(scopes), scopes.join("+") || "(leer)").toBe(expected);
    }
  });

  test("the examples from the specification", () => {
    expect(minRole([])).toBe("viewer");
    expect(minRole(["read"])).toBe("viewer");
    expect(minRole(["comment"])).toBe("commenter");
    expect(minRole(["write"])).toBe("editor");
    expect(minRole(["write", "comment"])).toBe("editor");
    expect(minRole(["verdict"])).toBe("editor");
  });
});

test("roles.ts has no runtime imports, so the web UI loads it without Node", () => {
  const source = readFileSync(new URL("./roles.ts", import.meta.url), "utf8");
  const imports = source.split("\n").filter((line) => /^\s*(import|export)\b.*\bfrom\b/.test(line));
  expect(imports).toEqual(['import type { TokenScope } from "./index.ts";']);
  expect(source).not.toMatch(/\brequire\(|\bimport\(/);
});
