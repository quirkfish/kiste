// Filter, Suchbegriff und Sortierung der Asset-Ansicht. Sie stehen in der Adresse, damit Ansichten
// teilbar sind und die Zurück-Taste sie wiederherstellt.
import {
  ASSET_KINDS,
  ASSET_TYPES,
  type AssetKind,
  type AssetType,
  normalizeTag,
  SEARCH_MATCHES,
  SEARCH_SORTS,
  type SearchMatch,
  type SearchSort,
  USAGE_STATES,
  type UsageState,
  VERSION_STATUSES,
  type VersionStatus,
} from "@kiste/core";

export type AssetSearch = {
  q?: string;
  /**
   * Nur Assets dieses Projekts (Slug), gesetzt über die Projekte der Seitenleiste. Es ist kein Filter der Leiste
   * (`FILTER_KEYS`): Es zählt nicht mit, und „Filter zurücksetzen“ lässt es stehen. Die Projektansicht `/p/<slug>`
   * hat ihr Projekt in der Adresse, und das geht vor.
   */
  project?: string;
  /**
   * Nur Assets oder nur Kandidaten-Sets. Ohne Angabe zeigt die Bibliothek beide in einer Liste (`kind=any` der API); die
   * Projektansicht hat für Sets einen eigenen Reiter und fragt nur Assets.
   */
  kind?: AssetKind;
  type?: AssetType;
  /** Status der aktuellen Version; bei Sets (`kind`) gibt es ihn nicht (ADR 0006), dort fällt er weg. */
  status?: VersionStatus;
  /** Trifft auch Unter-Tags: `stil` findet `stil/lowpoly`. */
  tag?: string;
  /** Handle (oder ID) der Person bzw. des Agenten, die die aktuelle Version angelegt hat. */
  creator?: string;
  /** Angelegt ab bzw. bis, als `JJJJ-MM-TT` (UTC-Tage). */
  from?: string;
  to?: string;
  sort?: SearchSort;
  /**
   * Wie mehrere Suchwörter wirken. Mit Suchbegriff genügt eines (ODER, die Suche nach Bedarf); in der Adresse steht nur
   * die Abweichung, `all` (alle Wörter müssen vorkommen).
   */
  match?: SearchMatch;
  /** Nur Assets mit offenen Kommentaren. */
  openComments?: true;
  /** „Im Spiel“ (ADR 0023); nur Assets, bei Sets fällt er weg. */
  inGame?: UsageState;
  /** Archivierte Assets einblenden. */
  archived?: true;
  /** Nur der Papierkorb (ADR 0024); hat Vorrang vor `archived`. */
  trash?: true;
  /** Nur Assets mit Löschvorschlag (ADR 0024). */
  deletionSuggested?: true;
  /** Verworfene Assets zeigen: Die Bibliothek blendet sie standardmäßig aus (sie stehen bei „Freigegebene zuerst“ am Ende). */
  withRejected?: true;
  /** Darstellung als Tabelle statt als Raster (Standard: Raster, dort ist Audio zu sehen und zu hören). */
  view?: "list";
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
  "inGame",
  "archived",
  "trash",
  "deletionSuggested",
  "withRejected",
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

/** Ein Kalendertag `JJJJ-MM-TT`; `2026-02-31` kennt der Server nicht (422), also fällt es hier weg. */
function day(value: unknown) {
  const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  const [year = 0, month = 0, date = 0] = match.slice(1).map(Number);
  // `setUTCFullYear` statt `Date.UTC`: Jahre unter 100 bleiben, wie sie sind.
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, date);
  const valid =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === date;
  return valid ? match[0] : undefined;
}

/**
 * Darf ein Datum aus dem Datumsfeld sofort übernommen werden? Leer (Feld geleert) oder mit vierstelligem Jahr ab 1000. Beim
 * Tippen des Jahres ergeben schon „0002“, „0020“ und „0202“ gültige Daten, die keine Suche verdienen; sie warten, bis das
 * Feld verlassen wird.
 */
export const isPlausibleDay = (value: string) => value === "" || /^[1-9]\d{3}-/.test(value);

/**
 * Sortierung nach Relevanz gibt es nur mit Suchbegriff; ohne ihn fragt der Server sonst mit 422 ab. Ein Set hat keinen
 * Status (ADR 0006): Mit `kind` fällt er weg, der Filter ist dort ausgeblendet und soll nicht unsichtbar weiterwirken.
 * `match` wirkt nur mit Suchbegriff, und nur `all` weicht vom Standard ab.
 */
const normalize = (search: AssetSearch): AssetSearch => ({
  ...search,
  sort: search.sort === "relevance" && !search.q ? undefined : search.sort,
  status: search.kind === "candidate_set" ? undefined : search.status,
  inGame: search.kind === "candidate_set" ? undefined : search.inGame,
  match: search.q && search.match === "all" ? "all" : undefined,
});

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel
 * steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert.
 */
export function parseAssetSearch(raw: Record<string, unknown>): AssetSearch {
  return normalize({
    q: text(raw.q),
    project: text(raw.project),
    // `any` (alte Links, die API) ist der Standard der Bibliothek und steht nicht in der Adresse.
    kind: oneOf(ASSET_KINDS, raw.kind),
    type: oneOf(ASSET_TYPES, raw.type),
    status: oneOf(VERSION_STATUSES, raw.status),
    tag: text(raw.tag),
    creator: text(raw.creator),
    from: day(raw.from),
    to: day(raw.to),
    sort: oneOf(SEARCH_SORTS, raw.sort),
    match: oneOf(SEARCH_MATCHES, raw.match),
    openComments: raw.openComments === true ? true : undefined,
    inGame: oneOf(USAGE_STATES, raw.inGame),
    archived: raw.archived === true ? true : undefined,
    trash: raw.trash === true ? true : undefined,
    deletionSuggested: raw.deletionSuggested === true ? true : undefined,
    withRejected: raw.withRejected === true ? true : undefined,
    view: raw.view === "list" ? "list" : undefined,
  });
}

/** Neuer Zustand nach einer Änderung; ungültige und leere Werte entfernen den Wert. */
export function changeAssetSearch(current: AssetSearch, patch: SearchPatch): AssetSearch {
  return parseAssetSearch({ ...current, ...patch });
}

/** Angezeigte Sortierung: Standard ist „Freigegebene zuerst“ mit Suchbegriff (Suche nach Bedarf), sonst „Neueste“. */
export function sortOf(search: AssetSearch): SearchSort {
  return normalize(search).sort ?? (search.q ? "relevance" : "created");
}

/** Wie die Suchwörter wirken: mit Suchbegriff genügt eines (Standard), `all` verlangt alle; ohne Suchbegriff gibt es nichts zu verknüpfen. */
export const matchOf = (search: AssetSearch): SearchMatch =>
  search.q ? (search.match ?? "any") : "all";

/** Längster Suchbegriff, den der Server annimmt. */
export const SEARCH_Q_MAX = 500;

/** Eingabe, die der Server mit 422 ablehnen würde: Die Ansicht zeigt dafür einen Hinweis statt einer Fehlerkarte. */
export type SearchIssue = "qTooLong" | "tagInvalid";

/** Was an Suchbegriff und Tag der Suche nicht stimmt, oder `undefined`; dann kann die Abfrage hinaus. */
export function searchIssue(search: AssetSearch): SearchIssue | undefined {
  if (search.q && search.q.length > SEARCH_Q_MAX) return "qTooLong";
  if (search.tag) {
    try {
      normalizeTag(search.tag);
    } catch {
      return "tagInvalid";
    }
  }
  return undefined;
}

/** Anzahl der gesetzten Filter (ohne Suchbegriff und Sortierung). */
export const activeFilters = (search: AssetSearch) =>
  FILTER_KEYS.filter((key) => search[key] !== undefined).length;

/**
 * Query-Parameter für `GET /search` (ohne `cursor` und `limit`); den Status gibt es bei Sets nicht, er geht nicht mit.
 * Die Bibliothek fragt Assets und Sets in einer Liste (`kind=any`), die Projektseite (`project`) nur Assets. Darstellung
 * und verworfene Assets gehen nicht mit: Sie sind Sache der Oberfläche.
 */
export function searchParams(search: AssetSearch, project?: string) {
  return {
    q: search.q,
    match: search.q ? matchOf(search) : undefined,
    project: project ?? search.project,
    kind: search.kind ?? (project ? undefined : ("any" as const)),
    type: search.type,
    status: search.kind === "candidate_set" ? undefined : search.status,
    tag: search.tag,
    creator: search.creator,
    from: search.from,
    to: search.to,
    sort: sortOf(search),
    openComments: search.openComments ? ("true" as const) : undefined,
    inGame: search.kind === "candidate_set" ? undefined : search.inGame,
    archive: search.trash ? ("trash" as const) : search.archived ? ("all" as const) : undefined,
    deletionSuggested: search.deletionSuggested ? ("true" as const) : undefined,
  };
}

/** Die Filter, die `kiste search` nicht kennt: Sie wirken nur in der Oberfläche. */
const CLI_GAPS = [
  "creator",
  "from",
  "to",
  "openComments",
  "archived",
  "trash",
  "deletionSuggested",
] as const;
export type CliGap = (typeof CLI_GAPS)[number];

/**
 * Ein Wort für die Shell: Einfache Wörter in Anführungszeichen, wie man sie tippen würde; alles andere in einfachen, in
 * denen die Shell nichts auswertet (`$(…)`, Backticks, `!`). Der Text kann aus einem fremden Link stammen.
 */
const shellWord = (text: string) =>
  /^[\p{L}\p{N} _.,:;/@+=#-]*$/u.test(text) ? `"${text}"` : `'${text.replaceAll("'", "'\\''")}'`;

/** Slugs, Handles und Tags stehen ohne Anführungszeichen da, solange nichts darin der Shell etwas sagt. */
const optionValue = (text: string) => (/^[\w./@:+=-]+$/.test(text) ? text : shellWord(text));

/**
 * Der gleichwertige Befehl der CLI (`kiste search …`) zur Suche, wie ihn die Agent-Sicht zeigt, und die Filter, die die CLI
 * nicht kennt (`unsupported`; sie fehlen im Befehl). Er fragt dasselbe wie `searchParams`: `--any` ist `match=any`, die
 * Sortierung steht nur, wenn sie von der des Servers abweicht (Relevanz mit Suchbegriff, sonst Neueste), die Art nur,
 * wenn sie von den Assets abweicht.
 */
export function agentCommand(search: AssetSearch, project?: string) {
  const params = searchParams(search, project);
  const words = ["kiste", "search"];
  if (params.q) words.push(shellWord(params.q));
  if (params.project) words.push("--project", optionValue(params.project));
  if (params.type) words.push("--type", params.type);
  if (params.status) words.push("--status", params.status);
  if (params.tag) words.push("--tag", optionValue(params.tag));
  if (params.inGame) words.push("--in-game", params.inGame);
  if (params.match === "any") words.push("--any");
  if (params.sort !== (params.q ? "relevance" : "created")) words.push("--sort", params.sort);
  if (params.kind && params.kind !== "asset") words.push("--kind", params.kind);
  return { command: words.join(" "), unsupported: CLI_GAPS.filter((key) => search[key]) };
}
