// Projektrollen (F-72, ADR 0016): die Rollenleiter ist die Scope-Leiter von ADR 0008. Reine Richtlinie ohne Laufzeit-Importe,
// damit die Web-UI sie ohne Node und Drizzle laden kann (`useCan`).
import type { TokenScope } from "./index.ts";

/**
 * Projektrollen, aufsteigend; jede schließt die darunter ein. Die Werte sind zugleich Bezeichner in Code, Datenbank und API:
 * `viewer` (Betrachter, wirkt wie `read`), `commenter` (Kommentator, zusätzlich `comment`), `editor` (Bearbeiter, zusätzlich
 * `write`) und `project_admin` (Projekt-Admin: wie Bearbeiter, dazu Projektverwaltung).
 */
export const PROJECT_ROLES = ["viewer", "commenter", "editor", "project_admin"] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** Die kleinste Rolle, die einen Scope hat. */
const SCOPE_ROLE: Record<TokenScope, ProjectRole> = {
  read: "viewer",
  comment: "commenter",
  write: "editor",
};

/** true, wenn `role` mindestens `min` ist. */
export function roleAtLeast(role: ProjectRole, min: ProjectRole): boolean {
  return PROJECT_ROLES.indexOf(role) >= PROJECT_ROLES.indexOf(min);
}

/** true, wenn die Rolle den Scope hat (so wirkt sie wie ein Token mit diesem Scope). */
export function roleAllows(role: ProjectRole, scope: TokenScope): boolean {
  return roleAtLeast(role, SCOPE_ROLE[scope]);
}

/** Die kleinste Rolle, die alle Scopes hat; ohne Scopes `viewer`. */
export function minRole(scopes: readonly TokenScope[]): ProjectRole {
  return scopes.reduce<ProjectRole>(
    (min, scope) => (roleAtLeast(SCOPE_ROLE[scope], min) ? SCOPE_ROLE[scope] : min),
    "viewer",
  );
}
