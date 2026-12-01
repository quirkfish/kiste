// What the signed-in person may do in a project (F-72, ADR 0016): the pure rule `can` and the hooks for it. The role
// comes from the project DTO (`projectsQuery`, refetched on focus), not from `me`, so a role change arrives without a
// reload. The server checks every request anyway; this only decides what the UI offers.
import { type ProjectRole, roleAllows, roleAtLeast } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { meQuery, projectsQuery } from "@/api";

/** What the UI offers: read, comment, write (content) and manage the project. */
export type ProjectAction = "read" | "comment" | "write" | "manage";

/**
 * May someone with this role perform the action? Global admins may do everything; without a role nothing (fail
 * closed). `read`, `comment` and `write` follow the token scopes (ADR 0008), `manage` needs project admin. Pure, so lists
 * can call it per project.
 */
export function can(
  who: { isAdmin: boolean; role: ProjectRole | undefined },
  action: ProjectAction,
): boolean {
  if (who.isAdmin) return true;
  if (!who.role) return false;
  return action === "manage"
    ? roleAtLeast(who.role, "project_admin")
    : roleAllows(who.role, action);
}

/**
 * The signed-in person's role in the project (slug or ID) from the project list; `undefined` while the list loads,
 * without an entry for the project, or without `project`.
 */
export function useRole(project: string | undefined): {
  role: ProjectRole | undefined;
  loading: boolean;
} {
  const projects = useQuery(projectsQuery);
  const found = project
    ? projects.data?.find((p) => p.slug === project || p.id === project)
    : undefined;
  return { role: found?.role, loading: projects.isPending };
}

/**
 * May the signed-in person perform the action in the project (slug or ID)? Global admins right away, without waiting
 * for the project list (no flicker); everyone else only once the list and role are loaded, `false` before. Without
 * `project` only global admins count.
 */
export function useCan(project: string | undefined, action: ProjectAction): boolean {
  const me = useQuery(meQuery);
  const { role } = useRole(project);
  return can({ isAdmin: me.data?.isAdmin ?? false, role }, action);
}
