// Kandidaten-Sets (F-20–F-23, ADR 0020, ADR 0021): der Zustand der Ansicht in der Adresse (Einzelansicht, Kachelgröße)
// und die Regeln dahinter (Nachbarn, Favorit, Wahl, Behalten, Rohmaterial, was „Nehmen“ und „+ Behalten“ dürfen), ohne
// React.
import type { Candidate, CandidateSet } from "@kiste/api";
import type { TFunction } from "i18next";
import { mainFile, viewableImage } from "@/lib/version-info";

/** Kachelgrößen des Rasters ab `sm`: klein, mittel (Standard), groß. */
export const TILE_SIZES = ["s", "m", "l"] as const;
export type TileSize = (typeof TILE_SIZES)[number];
export const DEFAULT_TILE_SIZE = "m" as const;
/** Bis zu so vielen Kacheln teilen sich die ganze Breite (die meisten Sets); eine Wahl der Größe braucht es dann nicht. */
export const FILL_TILES = 6;

/**
 * Zustand der Ansicht in der Adresse: `c` ist die Nummer des Kandidaten in der Einzelansicht (ohne: das Raster), `size`
 * die Kachelgröße (ohne: die mittlere).
 */
export type CandidateSearch = {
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
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg (auch das alte `?mark=`), statt die Seite zu brechen.
 * Jeder Schlüssel steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert.
 */
export function parseCandidateSearch(raw: Record<string, unknown>): CandidateSearch {
  return {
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

/**
 * Die Kachel, die im Raster hervorgehoben ist: die mit der Nummer des Cursors, sonst die nächste danach, sonst die
 * letzte. Ohne Cursor ist es die erste. Gibt den Index in `list`, `-1` bei einer leeren Liste.
 */
export function cursorIndex(list: readonly Candidate[], cursor: number | undefined): number {
  if (list.length === 0) return -1;
  if (cursor === undefined) return 0;
  const index = list.findIndex((candidate) => candidate.number >= cursor);
  return index === -1 ? list.length - 1 : index;
}

/** Der Nachbar des Kandidaten mit der Nummer `number` in `list`, nach Nummer: `1` der nächste, `-1` der vorige. */
export const adjacent = (list: readonly Candidate[], number: number, direction: 1 | -1) =>
  direction > 0
    ? list.find((candidate) => candidate.number > number)
    : list.findLast((candidate) => candidate.number < number);

/**
 * Was ein Set über seine Kandidaten weiß (ADR 0020, ADR 0021): Favorit des Agenten, Wahl, Entscheidung, das Ziel mit
 * der Version der Wahl dort (`target.version`) und seiner aktuellen (`target.currentVersion`) und ob es ein
 * Rohmaterial-Set ist (`raw`).
 */
export type SetChoices = Pick<CandidateSet, "favorite" | "pick" | "decision" | "target" | "raw">;

/**
 * Was eine Kachel trägt: `favorite` (der Favorit des Agenten), `isPick` (die Wahl des Sets; vor einer Entscheidung ist
 * das der Favorit), `picked` (die Wahl nach einer Entscheidung `picked` eines Menschen: erst dann heißt sie „Gewählt“,
 * ADR 0021), `rejected` (die Wahl nach „Keiner passt“, ihre Version ist verworfen), `current` (die Version der Wahl ist
 * die aktuelle des Ziels), `unbuilt` (in einem Rohmaterial-Set hat der Agent aus dem Kandidaten noch keine Version des
 * Ziels gebaut), `kept` (als eigenes Asset behalten, mit Ref) und `keeping` („+ Behalten“ wartet noch).
 */
export type CandidateState = {
  favorite: boolean;
  isPick: boolean;
  picked: boolean;
  rejected: boolean;
  current: boolean;
  unbuilt: boolean;
  kept: boolean;
  keeping: boolean;
};

export function candidateState(
  set: SetChoices,
  candidate: Candidate,
  keeping: ReadonlySet<number> = new Set(),
): CandidateState {
  const isPick = set.pick === candidate.number;
  // Ohne sichtbares Ziel fehlt auch `targetVersion`; das Set weiß es dann selbst nicht besser.
  const unbuilt = set.raw && candidate.targetVersion === null;
  return {
    favorite: set.favorite === candidate.number,
    isPick,
    picked: isPick && set.decision?.kind === "picked",
    rejected: isPick && set.decision?.kind === "none",
    // Ohne sichtbares Ziel (es liegt heute in einem anderen Projekt) weiß die Ansicht es nicht; „Nehmen“ ginge dort ohnehin
    // nicht (`target_moved`), also gilt die Wahl als aktuell. Eine nicht gebaute Wahl hat keine Version im Ziel.
    current:
      isPick &&
      !unbuilt &&
      (set.target === null || set.target.version === set.target.currentVersion),
    unbuilt,
    kept: candidate.promoted !== null,
    keeping: keeping.has(candidate.number) && candidate.promoted === null,
  };
}

/**
 * „Nehmen“ macht die Version eines Kandidaten zur aktuellen des Ziels (ADR 0021). Es geht an jedem Kandidaten außer der
 * Wahl, und an der Wahl, wenn ihre Version nicht (mehr) die aktuelle ist: Ein späterer Upload oder ein anderer Lauf hat
 * sie verdrängt, „Nehmen“ holt sie zurück. In einem Rohmaterial-Set macht „Nehmen“ einen nicht gebauten Kandidaten nur
 * zur Wahl (der Agent baut ihn dann); an einer nicht gebauten Wahl gibt es deshalb nichts zu nehmen.
 */
export const canTake = (state: CandidateState) =>
  !state.isPick || (!state.current && !state.unbuilt);

/**
 * Ist die Wahl einer Entscheidung `picked` in einem Rohmaterial-Set noch nicht gebaut (ADR 0021)? Dann bleibt das Ziel,
 * wie es ist, bis der Agent daraus eine neue Version gebaut hat. `decision.pick` fehlt, wenn das Ziel verborgen ist; dann
 * weiß es die Ansicht nicht.
 */
export const awaitsBuild = (set: Pick<CandidateSet, "raw" | "decision">) =>
  set.raw && set.decision?.kind === "picked" && set.decision.pick?.version === null;

/**
 * Für Nehmen und Passt: Im Eingang rückt danach sofort der nächste Eintrag nach, und der zweite Klick eines Doppelklicks
 * (`detail` 2) träfe ihn an derselben Stelle und entschiede ihn ungesehen. Auf der Seite des Sets bleibt man (ADR 0021);
 * dort ersetzte der zweite Klick die eben zurückgehaltene Aktion nur. Die Tastatur klickt mit `detail` 0.
 */
export const firstClickOnly = (handler: () => void) => (event: { detail: number }) => {
  if (event.detail <= 1) handler();
};

/** „+ Behalten“ geht an jedem Kandidaten außer der Wahl und schon behaltenen, auch an einem verdrängten Favoriten. */
export const canKeep = (state: CandidateState) => !state.isPick && !state.kept && !state.keeping;

/** Der Name, unter dem „+ Behalten“ das neue Asset anlegt: der Dateiname der Hauptdatei ohne Endung. */
export function keepName(candidate: Candidate) {
  const file = mainFile(candidate)?.path.split("/").at(-1) ?? "";
  const name = file.includes(".") ? file.slice(0, file.lastIndexOf(".")) : file;
  return name.trim() || `#${candidate.number}`;
}

/** Der Dateiname der Hauptdatei, wie die Kachel ihn zeigt. */
export const fileName = (candidate: Candidate) => mainFile(candidate)?.path.split("/").at(-1) ?? "";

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
 * Name eines Kandidaten für Screenreader: Nummer und was die Kachel trägt, z. B. „Kandidat 12, Favorit des Agenten,
 * Gewählt“. „Gewählt“ und „Verworfen“ erst nach einer Entscheidung (ADR 0021); vorher nur „Favorit des Agenten“.
 */
export const candidateLabel = (t: TFunction, candidate: Candidate, state: CandidateState) =>
  [
    t("sets.candidate", { number: candidate.number }),
    state.favorite && t("sets.badge.favorite"),
    state.picked && t("sets.badge.picked"),
    state.rejected && t("sets.badge.rejected"),
    state.kept && t("sets.badge.kept"),
    state.keeping && t("sets.badge.keeping"),
  ]
    .filter(Boolean)
    .join(", ");
