// New assets per project (ADR 0025, section 2) for the sidebar, "Mark all as seen" and "Start pass · n".
import { useQuery } from "@tanstack/react-query";
import { castSidebarQuery } from "@/api";
import { useHeldActions } from "@/components/sets/held";
import { seenProjectSlugs } from "@/lib/held-actions";

/**
 * The number of new assets per project (`counts.new` from `GET /cast/counts`). While "Mark all as seen" is held back or
 * in flight for a project, it is 0 there: the view already shows how it will look afterwards, and "Undo" restores the
 * number. The hook does not pass on the query's other numbers (the other states, `syncedAt`): they don't know about
 * held-back actions. `byProject` also finds a project by its ID; `undefined` while the numbers are missing.
 */
export function useProjectNew() {
  const counts = useQuery(castSidebarQuery);
  const seen = seenProjectSlugs(useHeldActions());
  const items = counts.data?.map((item) => ({
    projectId: item.projectId,
    projectSlug: item.projectSlug,
    new: seen.has(item.projectSlug) ? 0 : item.counts.new,
  }));
  return {
    items,
    byProject: (project: string) =>
      items?.find((item) => item.projectSlug === project || item.projectId === project),
  };
}
