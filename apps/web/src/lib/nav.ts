// Die Seitenleiste (ADR 0029, Abschnitt 1): Start, Bibliothek und die Projekte. Die Darstellung steht in
// `components/sidebar.tsx`; hier liegt, was sich ohne React prüfen lässt.
import type { Project } from "@kiste/api";
import { parseAssetSearch } from "@/lib/asset-search";
import { inventoryTotal, type StateCounts } from "@/lib/inventory";

/** Die Bibliothek: alle Assets, mit `?project=` nur die eines Projekts. */
export const LIBRARY = "/bibliothek";

/** `id` des Suchfelds der Bibliothek; ⌘K fokussiert es. */
export const SEARCH_FIELD_ID = "library-search";

/** Das Kürzel für die Suche, wie die Plattform es schreibt (Seitenleiste und Suchfeld der Bibliothek). */
export const SEARCH_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

/**
 * Welches Projekt der Seitenleiste zur aktuellen Ansicht gehört: auf seinen Seiten und in der Bibliothek mit `?project=`.
 * In der Bibliothek ohne Projekt `{}` (dort ist „Bibliothek“ der aktuelle Eintrag, auch mit Suchbegriff oder Filtern),
 * anderswo `undefined`.
 */
export function navScope(
  pathname: string,
  search: Record<string, unknown>,
): { project?: string } | undefined {
  const inProject = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  if (inProject) return { project: inProject };
  if (pathname !== LIBRARY) return undefined;
  const { project } = parseAssetSearch(search);
  return project ? { project } : {};
}

/**
 * Die Projekte der Seitenleiste: die aktiven mit Assets, nach Name, dazu das aktuelle (`current`, Slug), auch wenn es leer
 * ist, damit man sieht, wo man ist. Die übrigen leeren zählt `empty` für die Zeile „n leere Projekte“; leer heißt lauter
 * Nullen in `counts` (ein wartendes Set ohne Ziel zählt). Solange die Zahlen fehlen (`counts` undefiniert, lädt oder
 * gescheitert), stehen alle aktiven da und `empty` ist 0: Lieber eine Zeile zu viel als ein verschwundenes Projekt.
 */
export function sidebarProjects(
  projects: readonly Project[],
  counts: readonly { projectId: string; counts: StateCounts }[] | undefined,
  current?: string,
): { listed: Project[]; empty: number } {
  const filled =
    counts &&
    new Set(counts.filter((item) => inventoryTotal(item.counts) > 0).map((item) => item.projectId));
  // Ein Projekt ohne Eintrag in `counts` ist leer, wie auf dem Start.
  const hidden = (project: Project) =>
    filled !== undefined && !filled.has(project.id) && project.slug !== current;
  const active = projects.filter((project) => !project.archivedAt);
  return {
    listed: active.filter((p) => !hidden(p)).sort((a, b) => a.name.localeCompare(b.name)),
    empty: active.filter(hidden).length,
  };
}

/**
 * Fokussiert das Suchfeld der Bibliothek und markiert den Text, damit der nächste Anschlag ihn ersetzt. Nach einem
 * Seitenwechsel gibt es das Feld erst, wenn die Seite steht; darum versucht es das einige Bilder lang, auch weil nur
 * das Feld der Bibliothek diese `id` trägt (das der Projektseite wäre gleich wieder weg).
 */
export function focusSearchField(tries = 60) {
  const field = document.getElementById(SEARCH_FIELD_ID);
  if (field instanceof HTMLInputElement) {
    field.focus();
    field.select();
  } else if (tries > 0) {
    requestAnimationFrame(() => focusSearchField(tries - 1));
  }
}
