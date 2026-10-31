// Kandidaten-Sets (F-20–F-23): der Zustand des Kontaktabzugs in der Adresse (Filter, Einzelansicht, Kachelgröße) und die
// Rechenregeln dahinter (Zähler, Nachbarn, Markierungen), ohne React.
import type { Candidate, CandidateMark, CandidateSet, CandidateSetDetail } from "@kiste/api";
import { CANDIDATE_MARKS } from "@kiste/core";
import type { TFunction } from "i18next";
import { viewableImage } from "@/lib/version-info";

/** Kachelgrößen des Rasters ab `sm`: klein, mittel (Standard), groß. */
export const TILE_SIZES = ["s", "m", "l"] as const;
export type TileSize = (typeof TILE_SIZES)[number];
export const DEFAULT_TILE_SIZE = "m" as const;
/** Bis zu so vielen Kacheln teilen sich die ganze Breite (die meisten Sets); eine Wahl der Größe braucht es dann nicht. */
export const FILL_TILES = 6;

/**
 * Zustand des Kontaktabzugs in der Adresse: `mark` filtert nach Markierung (ohne: alle), `c` ist die Nummer des
 * Kandidaten in der Einzelansicht (ohne: das Raster), `size` die Kachelgröße (ohne: die mittlere).
 */
export type CandidateSearch = {
  mark?: CandidateMark;
  c?: number;
  size?: Exclude<TileSize, typeof DEFAULT_TILE_SIZE>;
};

/** Änderung am Zustand: rohe Eingaben, die `changeCandidateSearch` prüft; `undefined` entfernt den Wert. */
export type CandidateSearchPatch = { [K in keyof CandidateSearch]?: unknown };

/** Kandidatennummer aus der Adresse: eine positive ganze Zahl (der Router liest `?c=5` als Zahl, andere Router als Text). */
function candidateNumber(value: unknown) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel steht im
 * Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so überschreibt der Wert
 * `undefined` einen ungültigen Rohwert.
 */
export function parseCandidateSearch(raw: Record<string, unknown>): CandidateSearch {
  return {
    mark: CANDIDATE_MARKS.find((mark) => mark === raw.mark),
    c: candidateNumber(raw.c),
    size: raw.size === "s" || raw.size === "l" ? raw.size : undefined,
  };
}

/** Neuer Zustand nach einer Änderung; ungültige und leere Werte entfernen den Wert. */
export function changeCandidateSearch(
  current: CandidateSearch,
  patch: CandidateSearchPatch,
): CandidateSearch {
  return parseCandidateSearch({ ...current, ...patch });
}

/** Die Kachelgröße, die gilt. */
export const tileSizeOf = (search: CandidateSearch): TileSize => search.size ?? DEFAULT_TILE_SIZE;

/** Anzahl der Kandidaten je Markierung, insgesamt und übernommen (aus den geladenen Kandidaten, nicht vom Server). */
export function countMarks(candidates: readonly Candidate[]): CandidateSet["counts"] {
  const counts = { none: 0, favorite: 0, rejected: 0, total: candidates.length, promoted: 0 };
  for (const candidate of candidates) {
    counts[candidate.mark]++;
    if (candidate.promoted) counts.promoted++;
  }
  return counts;
}

/** Die Kandidaten mit dieser Markierung; ohne Angabe alle. */
export const filterByMark = (candidates: readonly Candidate[], mark?: CandidateMark) =>
  mark ? candidates.filter((candidate) => candidate.mark === mark) : [...candidates];

/**
 * Die Kachel, die im Raster hervorgehoben ist: die mit der Nummer des Cursors, sonst die nächste danach, sonst die
 * letzte. Fällt der Kandidat des Cursors aus dem Filter (er wurde markiert), rückt der Cursor so auf den nächsten vor.
 * Ohne Cursor ist es die erste. Gibt den Index in `list`, `-1` bei einer leeren Liste.
 */
export function cursorIndex(list: readonly Candidate[], cursor: number | undefined): number {
  if (list.length === 0) return -1;
  if (cursor === undefined) return 0;
  const index = list.findIndex((candidate) => candidate.number >= cursor);
  return index === -1 ? list.length - 1 : index;
}

/**
 * Der Nachbar des Kandidaten mit der Nummer `number` in `list`, nach Nummer: `1` der nächste, `-1` der vorige.
 * `number` muss nicht in der Liste stehen (die Einzelansicht zeigt auch einen Kandidaten, den der Filter nicht mehr trifft).
 */
export const adjacent = (list: readonly Candidate[], number: number, direction: 1 | -1) =>
  direction > 0
    ? list.find((candidate) => candidate.number > number)
    : list.findLast((candidate) => candidate.number < number);

/** Die Markierung nach Druck auf eine Taste: Dieselbe noch einmal nimmt sie zurück. */
export const toggledMark = (
  current: CandidateMark,
  wanted: Exclude<CandidateMark, "none">,
): CandidateMark => (current === wanted ? "none" : wanted);

/** Ein Kandidat lässt sich nur einmal übernehmen. */
export const isPromotable = (candidate: Candidate) => candidate.promoted === null;

/** Die Kandidaten, über die noch niemand geurteilt hat: ohne Markierung und nicht übernommen. „Alle offenen verwerfen“ trifft sie. */
export const openCandidates = (candidates: readonly Candidate[]) =>
  candidates.filter((candidate) => candidate.mark === "none" && candidate.promoted === null);

/** Eine Markierung, die unterwegs zum Server ist: die Kandidaten (`ids`) und die neue Markierung. */
export type PendingMark = { ids: readonly string[]; mark: CandidateMark };

/**
 * Die Kandidaten mit den Markierungen, die noch unterwegs zum Server sind, in der Reihenfolge, in der sie gedrückt wurden
 * (die spätere gilt). Der Cache hält nur, was der Server bestätigt hat; was die Ansicht zeigt, ist dieser Stand darüber. So
 * gibt es nichts zurückzunehmen: Lehnt der Server eine Markierung ab, fällt sie aus der Liste, und die Kachel zeigt wieder den
 * bestätigten Stand (und die Markierungen, die dahinter warten, bleiben darüber).
 */
export function applyMarks(
  candidates: readonly Candidate[],
  pending: readonly PendingMark[],
): readonly Candidate[] {
  if (pending.length === 0) return candidates;
  const marks = new Map<string, CandidateMark>();
  for (const { ids, mark } of pending) for (const id of ids) marks.set(id, mark);
  return candidates.map((candidate) => {
    const mark = marks.get(candidate.id);
    return mark === undefined || mark === candidate.mark ? candidate : { ...candidate, mark };
  });
}

/** Das Set mit den Kandidaten, die der Server geliefert hat (seine Markierungen gelten). */
export function withCandidates(
  data: CandidateSetDetail,
  updated: readonly Candidate[],
): CandidateSetDetail {
  const byId = new Map(updated.map((candidate) => [candidate.id, candidate]));
  return {
    ...data,
    candidates: data.candidates.map((candidate) => byId.get(candidate.id) ?? candidate),
  };
}

/** So oft fragt die Ansicht höchstens nach Thumbnails, die der Server noch erzeugt (alle 3 s, also etwa zwei Minuten). */
export const THUMBNAIL_POLLS = 40;

/**
 * Fehlen Bild-Kandidaten noch die Thumbnails? Sie entstehen per Job nach dem Anlegen; solange das läuft, fragt die
 * Ansicht nach. Kandidaten, die keine Bilder sind, bekommen nie eins und zählen nicht.
 */
export const awaitsThumbnails = (candidates: readonly Candidate[]) =>
  candidates.some((candidate) => candidate.thumbnailSha256 === null && viewableImage(candidate));

/**
 * Entstehen Vorschaubilder einer Karte in der Liste noch? Das weiß nur der Server (`previewPending`): Ein Thumbnail-Job
 * eines Kandidaten, der in die Vorschau gehört, wartet oder läuft. Wie viele Bilder schon da sind, sagt es nicht: Vier
 * spätere Kandidaten können fertig sein, während die ersten noch rechnen, und ein 3D-Modell bekommt nie eins.
 */
export const awaitsPreviews = (sets: readonly CandidateSet[]) =>
  sets.some((set) => set.previewPending);

/**
 * Name eines Kandidaten für Screenreader: Nummer, Markierung und ob er schon übernommen ist, z. B.
 * „Kandidat 12, Favorit, übernommen“.
 */
export const candidateLabel = (t: TFunction, candidate: Candidate) =>
  [
    t("sets.candidate", { number: candidate.number }),
    candidate.mark !== "none" && t(`sets.mark.${candidate.mark}`),
    candidate.promoted && t("sets.promoted"),
  ]
    .filter(Boolean)
    .join(", ");
