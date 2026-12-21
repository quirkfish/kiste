// Helpers for UI tests with project roles (F-72, ADR 0016): a person without admin rights who has a role in the
// project, and waiting until the UI knows that role.

import { PROJECT_ROLES } from "@kiste/core";
import type { ProjectRole } from "@quirkfish/kiste-api";
import { screen, within } from "@testing-library/react";
import { type FakeState, project } from "./test-utils";

/** The four project roles, in ascending order. */
export const ROLES: readonly ProjectRole[] = PROJECT_ROLES;

/** The part of `FakeState` for a person without admin rights who has `role` in project `slug`. */
export function asRole(role: ProjectRole, slug = "moonbase"): Pick<FakeState, "me" | "projects"> {
  return { me: { isAdmin: false }, projects: [project(slug, { role })] };
}

/**
 * Waits until the sidebar shows project `name`: it shares `projectsQuery` with `useCan`, so from then on the UI knows
 * the role. Before that, a test for missing buttons would pass even without any role check. A project without assets
 * only appears there as a count in "n empty projects" (ADR 0029), unless you are on one of its pages.
 */
export async function roleLoaded(name: string) {
  const nav = within(await screen.findByRole("navigation", { name: "Projects" }));
  // The name may be followed by the quiet "n new" badge (ADR 0025).
  const link = new RegExp(`^(${name}(, \\d+ new)?|\\d+ empty projects?)$`);
  await nav.findAllByRole("link", { name: link });
}
