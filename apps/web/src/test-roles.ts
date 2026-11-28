// Hilfen für Oberflächen-Tests mit Projektrollen (F-72, ADR 0016): eine Person ohne Admin-Rechte mit einer Rolle im
// Projekt, und das Warten, bis die Oberfläche die Rolle kennt.
import type { ProjectRole } from "@kiste/api";
import { PROJECT_ROLES } from "@kiste/core";
import { screen, within } from "@testing-library/react";
import { type FakeState, project } from "./test-utils";

/** Die vier Projektrollen, aufsteigend. */
export const ROLES: readonly ProjectRole[] = PROJECT_ROLES;

/** Der Teil von `FakeState` für eine Person ohne Admin-Rechte mit `role` im Projekt `slug`. */
export function asRole(role: ProjectRole, slug = "space-boys"): Pick<FakeState, "me" | "projects"> {
  return { me: { isAdmin: false }, projects: [project(slug, { role })] };
}

/**
 * Wartet, bis die Seitenleiste das Projekt `name` zeigt: Sie teilt `projectsQuery` mit `useCan`, ab dann kennt die
 * Oberfläche die Rolle. Vorher bestünde ein Test auf fehlende Knöpfe auch ohne Rollenprüfung.
 */
export async function roleLoaded(name: string) {
  const nav = await screen.findByRole("navigation", { name: "Projects" });
  // Hinter dem Namen kann die ruhige Marke „n neu“ stehen (ADR 0025).
  await within(nav).findByRole("link", { name: new RegExp(`^${name}(, \\d+ new)?$`) });
}
