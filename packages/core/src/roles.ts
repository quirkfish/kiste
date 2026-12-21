// Project roles (F-72, ADR 0016): the role ladder is the scope ladder of ADR 0008. Pure policy without runtime imports,
// so the web UI can load it without Node and Drizzle (`useCan`).
import type { TokenScope } from "./index.ts";

/**
 * Project roles, ascending; each includes the ones below it. The values are also identifiers in code, database and API:
 * `viewer` (acts like `read`), `commenter` (adds `comment`), `editor` (adds `write`) and `project_admin` (like editor,
 * plus project administration).
 */
export const PROJECT_ROLES = ["viewer", "commenter", "editor", "project_admin"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** The lowest role that has a scope. */
const SCOPE_ROLE: Record<TokenScope, ProjectRole> = {
  read: "viewer",
  comment: "commenter",
  write: "editor",
  // Approving, rejecting and deciding sets need write access to the project as well (ADR 0008).
  verdict: "editor",
};

/** true if `role` is at least `min`. */
export function roleAtLeast(role: ProjectRole, min: ProjectRole): boolean {
  return PROJECT_ROLES.indexOf(role) >= PROJECT_ROLES.indexOf(min);
}

/** true if the role has the scope (so it acts like a token with that scope). */
export function roleAllows(role: ProjectRole, scope: TokenScope): boolean {
  return roleAtLeast(role, SCOPE_ROLE[scope]);
}

/** The lowest role that has all scopes; `viewer` without scopes. */
export function minRole(scopes: readonly TokenScope[]): ProjectRole {
  return scopes.reduce<ProjectRole>(
    (min, scope) => (roleAtLeast(SCOPE_ROLE[scope], min) ? SCOPE_ROLE[scope] : min),
    "viewer",
  );
}
