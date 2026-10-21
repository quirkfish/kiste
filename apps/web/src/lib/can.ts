// Was die angemeldete Person in einem Projekt darf (F-72, ADR 0016): die reine Regel `can` und die Hooks dazu. Die Rolle
// kommt aus dem Projekt-DTO (`projectsQuery`, lädt beim Fokus neu), nicht aus `me`, damit ein Rollenwechsel ohne
// Neuladen ankommt. Der Server prüft ohnehin jede Anfrage; das hier entscheidet nur, was die Oberfläche anbietet.
import { type ProjectRole, roleAllows, roleAtLeast } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { meQuery, projectsQuery } from "@/api";

/** Was die Oberfläche anbietet: lesen, kommentieren, ändern (Inhalte) und das Projekt verwalten. */
export type ProjectAction = "read" | "comment" | "write" | "manage";

/**
 * Darf jemand mit dieser Rolle die Aktion? Globale Admins dürfen alles; ohne Rolle nichts (fail closed). `read`,
 * `comment` und `write` folgen den Token-Scopes (ADR 0008), `manage` braucht Projekt-Admin. Rein, damit Listen sie je
 * Projekt aufrufen können.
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
 * Die Rolle der angemeldeten Person im Projekt (Slug oder ID) aus der Projektliste; `undefined`, solange die Liste lädt,
 * ohne Eintrag zum Projekt oder ohne `project`.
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
 * Darf die angemeldete Person die Aktion im Projekt (Slug oder ID)? Globale Admins sofort, ohne auf die Projektliste zu
 * warten (kein Flackern); alle anderen erst mit geladener Liste und Rolle, vorher `false`. Ohne `project` zählt nur der
 * globale Admin.
 */
export function useCan(project: string | undefined, action: ProjectAction): boolean {
  const me = useQuery(meQuery);
  const { role } = useRole(project);
  return can({ isAdmin: me.data?.isAdmin ?? false, role }, action);
}
