// Filter, Suchbegriff und Sortierung der Asset-Ansicht. Sie stehen in der Adresse, damit Ansichten
// teilbar sind und die Zurück-Taste sie wiederherstellt.
import {
  ASSET_TYPES,
  type AssetType,
  SEARCH_SORTS,
  type SearchSort,
  VERSION_STATUSES,
  type VersionStatus,
} from "@kiste/core";

export type AssetSearch = {
  q?: string;
  /** Nur Kandidaten-Sets statt Assets (in der Suche über alle Projekte; die Projektansicht hat dafür einen eigenen Reiter). */
  kind?: "candidate_set";
  type?: AssetType;
  status?: VersionStatus;
  /** Trifft auch Unter-Tags: `stil` findet `stil/lowpoly`. */
  tag?: string;
  /** Handle (oder ID) der Person bzw. des Agenten, die die aktuelle Version angelegt hat. */
  creator?: string;
  /** Angelegt ab bzw. bis, als `JJJJ-MM-TT` (UTC-Tage). */
  from?: string;
  to?: string;
  sort?: SearchSort;
  /** Nur Assets mit offenen Kommentaren. */
  openComments?: true;
  /** Archivierte Assets einblenden. */
  archived?: true;
};

/** Änderung am Zustand: rohe Eingaben, die `changeAssetSearch` prüft; `undefined` entfernt den Wert. */
export type SearchPatch = { [K in keyof AssetSearch]?: unknown };

/** Die Filter ohne Suchbegriff und Sortierung. */
export const FILTER_KEYS = [
  "kind",
  "type",
  "status",
  "tag",
  "creator",
  "from",
  "to",
  "openComments",
  "archived",
] as const;

/** Alle Filter abwählen. */
export const NO_FILTERS: SearchPatch = Object.fromEntries(
  FILTER_KEYS.map((key) => [key, undefined]),
);

const oneOf = <T extends string>(list: readonly T[], value: unknown) =>
  list.find((item) => item === value);

/** Text aus der Adresse; `?q=2024` liest der Router als Zahl, deshalb auch Zahlen annehmen. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

const day = (value: unknown) =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

/** Sortierung nach Relevanz gibt es nur mit Suchbegriff; ohne ihn fragt der Server sonst mit 422 ab. */
const normalize = (search: AssetSearch): AssetSearch => ({
  ...search,
  sort: search.sort === "relevance" && !search.q ? undefined : search.sort,
});

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel
 * steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert.
 */
export function parseAssetSearch(raw: Record<string, unknown>): AssetSearch {
  return normalize({
    q: text(raw.q),
    kind: raw.kind === "candidate_set" ? "candidate_set" : undefined,
    type: oneOf(ASSET_TYPES, raw.type),
    status: oneOf(VERSION_STATUSES, raw.status),
    tag: text(raw.tag),
    creator: text(raw.creator),
    from: day(raw.from),
    to: day(raw.to),
    sort: oneOf(SEARCH_SORTS, raw.sort),
    openComments: raw.openComments === true ? true : undefined,
    archived: raw.archived === true ? true : undefined,
  });
}

/** Neuer Zustand nach einer Änderung; ungültige und leere Werte entfernen den Wert. */
export function changeAssetSearch(current: AssetSearch, patch: SearchPatch): AssetSearch {
  return parseAssetSearch({ ...current, ...patch });
}

/** Angezeigte Sortierung: Standard ist Relevanz mit Suchbegriff, sonst „Angelegt“. */
export function sortOf(search: AssetSearch): SearchSort {
  return normalize(search).sort ?? (search.q ? "relevance" : "created");
}

/** Anzahl der gesetzten Filter (ohne Suchbegriff und Sortierung). */
export const activeFilters = (search: AssetSearch) =>
  FILTER_KEYS.filter((key) => search[key] !== undefined).length;

/** Query-Parameter für `GET /search` (ohne `cursor` und `limit`). */
export function searchParams(search: AssetSearch, project?: string) {
  return {
    q: search.q,
    project,
    kind: search.kind,
    type: search.type,
    status: search.status,
    tag: search.tag,
    creator: search.creator,
    from: search.from,
    to: search.to,
    sort: sortOf(search),
    openComments: search.openComments ? ("true" as const) : undefined,
    archive: search.archived ? ("all" as const) : undefined,
  };
}
