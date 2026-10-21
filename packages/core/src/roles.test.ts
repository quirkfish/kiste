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
  // Ausgeschrieben, nicht aus der Leiter berechnet: so fällt eine falsche Zuordnung auf.
  const TABLE: Record<ProjectRole, Record<TokenScope, boolean>> = {
    viewer: { read: true, comment: false, write: false },
    commenter: { read: true, comment: true, write: false },
    editor: { read: true, comment: true, write: true },
    project_admin: { read: true, comment: true, write: true },
  };

  test.each(PROJECT_ROLES.flatMap((role) => TOKEN_SCOPES.map((scope) => [role, scope] as const)))(
    "%s und Scope %s",
    (role, scope) => {
      expect(roleAllows(role, scope)).toBe(TABLE[role][scope]);
    },
  );

  test("wer einen Scope darf, dessen höhere Rollen dürfen ihn auch", () => {
    for (const scope of TOKEN_SCOPES) {
      PROJECT_ROLES.forEach((role, i) => {
        if (roleAllows(role, scope)) {
          for (const higher of PROJECT_ROLES.slice(i)) expect(roleAllows(higher, scope)).toBe(true);
        }
      });
    }
  });
});

test("roleAtLeast ordnet PROJECT_ROLES lückenlos", () => {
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
  ];

  test("liefert für alle Teilmengen der Scopes, auch die leere, die kleinste Rolle, die alle hat", () => {
    expect(subsets).toHaveLength(2 ** TOKEN_SCOPES.length);
    for (const scopes of subsets) {
      const expected = PROJECT_ROLES.find((role) => scopes.every((s) => roleAllows(role, s)));
      expect(minRole(scopes), scopes.join("+") || "(leer)").toBe(expected);
    }
  });

  test("die Beispiele des Issues", () => {
    expect(minRole([])).toBe("viewer");
    expect(minRole(["read"])).toBe("viewer");
    expect(minRole(["comment"])).toBe("commenter");
    expect(minRole(["write"])).toBe("editor");
    expect(minRole(["write", "comment"])).toBe("editor");
  });
});

test("roles.ts hat keine Laufzeit-Imports, die Web-UI lädt es ohne Node", () => {
  const source = readFileSync(new URL("./roles.ts", import.meta.url), "utf8");
  const imports = source.split("\n").filter((line) => /^\s*(import|export)\b.*\bfrom\b/.test(line));
  expect(imports).toEqual(['import type { TokenScope } from "./index.ts";']);
  expect(source).not.toMatch(/\brequire\(|\bimport\(/);
});
