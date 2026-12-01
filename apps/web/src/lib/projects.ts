// Someone assigned to no project (F-72, ADR 0016) sees empty lists everywhere. Then dedicated empty states apply instead
// of "All done" or "Create the first one": the person can neither get anything done nor create a project.
import { useQuery } from "@tanstack/react-query";
import { meQuery, projectsQuery } from "@/api";

/**
 * True if the project list has loaded and is empty and the person is not a global admin. While the list loads or fails,
 * `false`: the places then show their loading or error state. Global admins without projects keep the usual texts,
 * since they can create one.
 */
export function useNoProjects(): boolean {
  const me = useQuery(meQuery);
  const projects = useQuery(projectsQuery);
  return !!me.data && !me.data.isAdmin && projects.data?.length === 0;
}
