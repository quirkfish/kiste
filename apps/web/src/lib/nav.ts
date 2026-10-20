// Die Seitenleiste als Liste (ADR 0012): Gruppen mit Einträgen, die sich einzeln ein- und ausschalten lassen. Die
// Darstellung steht in `components/sidebar.tsx`; hier liegt, was sich ohne React prüfen lässt.
import { ClockIcon, InboxIcon, LayoutGridIcon, type LucideIcon, SearchIcon } from "lucide-react";
import { parseAssetSearch } from "@/lib/asset-search";

/** Die Bibliothek: alle Assets, mit `?project=` nur die eines Projekts. */
export const LIBRARY = "/bibliothek";

/** `id` des Suchfelds der Bibliothek; ⌘K und der Eintrag „Suche“ fokussieren es. */
export const SEARCH_FIELD_ID = "library-search";

export type NavItem = {
  /** Schlüssel des Textes `nav.<id>`. */
  id: string;
  icon: LucideIcon;
  to: "/" | typeof LIBRARY;
  /** Aus: Der Eintrag erscheint nicht, bis seine Seite gebaut ist. */
  enabled: boolean;
  /** Ein Knopf statt eines Links: geht zur Bibliothek und fokussiert das Suchfeld (⌘K). */
  focusSearch?: true;
};

export type NavGroup = { id: string; items: readonly NavItem[] };

export const NAV: readonly NavGroup[] = [
  {
    id: "workshop",
    items: [
      // M4.5-03 baut den Eingang unter `/` und schaltet beide ein; bis dahin leitet `/` zur Bibliothek.
      { id: "inbox", icon: InboxIcon, to: "/", enabled: false },
      { id: "waiting", icon: ClockIcon, to: "/", enabled: false },
    ],
  },
  {
    id: "library",
    items: [
      { id: "assets", icon: LayoutGridIcon, to: LIBRARY, enabled: true },
      { id: "search", icon: SearchIcon, to: LIBRARY, enabled: true, focusSearch: true },
    ],
  },
];

/** Die Gruppen mit den eingeschalteten Einträgen; eine Gruppe ohne sichtbaren Eintrag entfällt. */
export function visibleNav(groups: readonly NavGroup[] = NAV): NavGroup[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => item.enabled) }))
    .filter((group) => group.items.length > 0);
}

/**
 * Welcher Eintrag der Seitenleiste die aktuelle Ansicht ist: ein Projekt (auf seinen Seiten und in der Bibliothek mit
 * `?project=`), ein Agent (Bibliothek mit `?creator=`) oder „Alle Assets“ (`{}`). Suchbegriff und Filter ändern daran
 * nichts. Anderswo ist keiner markiert (`undefined`); „Verwalten“ markiert sich selbst als aktiver Link.
 */
export function navScope(
  pathname: string,
  search: Record<string, unknown>,
): { project?: string; creator?: string } | undefined {
  const inProject = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  if (inProject) return { project: inProject };
  if (pathname !== LIBRARY) return undefined;
  const { project, creator } = parseAssetSearch(search);
  return project ? { project } : creator ? { creator } : {};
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
