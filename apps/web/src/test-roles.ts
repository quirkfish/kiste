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
 * Oberfläche die Rolle. Vorher bestünde ein Test auf fehlende Knöpfe auch ohne Rollenprüfung. Ein Projekt ohne Assets
 * steht dort nur als Zahl in „n empty projects“ (ADR 0029), außer man ist auf seinen Seiten.
 */
export async function roleLoaded(name: string) {
  const nav = within(await screen.findByRole("navigation", { name: "Projects" }));
  // Hinter dem Namen kann die ruhige Marke „n neu“ stehen (ADR 0025).
  const link = new RegExp(`^(${name}(, \\d+ new)?|\\d+ empty projects?)$`);
  await nav.findAllByRole("link", { name: link });
}
