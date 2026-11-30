// Neue Assets je Projekt (ADR 0025, Abschnitt 2) für Seitenleiste, „Alles gesehen“ und den Leerzustand des Eingangs.
import { useQuery } from "@tanstack/react-query";
import { castSidebarQuery } from "@/api";
import { useHeldActions } from "@/components/sets/held";
import { seenProjectSlugs } from "@/lib/held-actions";

/**
 * Die Zahl neuer Assets je Projekt (`counts.new` aus `GET /cast/counts`). Solange „Alles gesehen“ für ein Projekt
 * zurückgehalten wird oder unterwegs ist, steht dort 0: Die Ansicht zeigt schon, wie es danach aussieht, und „Rückgängig“
 * stellt die Zahl wieder her. Die übrigen Zahlen der Abfrage (die anderen Zustände, `syncedAt`) gibt der Hook nicht weiter:
 * Sie kennen die zurückgehaltenen Aktionen nicht. `byProject` findet ein Projekt auch über seine ID; `undefined`, solange
 * die Zahlen fehlen.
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
