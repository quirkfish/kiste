// Der Durchgang (ADR 0025, Abschnitt 4, #352): die neuen Assets eines Projekts nacheinander, mit Urteilen per Tastatur. Hier
// steht, was sich ohne React prüfen lässt: Adresse, Reihenfolge, Stelle, das nächste Asset ohne Urteil und die Urteile des
// Durchgangs. Die Darstellung steht unter `components/pass/`.
//
// Der Durchgang arbeitet auf einem Abzug der neuen Einträge, der beim Öffnen entsteht: Reihenfolge und „3 von 8“ bleiben
// stehen, auch wenn beurteilte Einträge die Liste des Servers verlassen. Neu laden (mit `?at=`) nimmt einen neuen Abzug.
import { ASSET_TYPES, type AssetType } from "@kiste/core";
import type { TFunction } from "i18next";
import { type CastEntry, castGroups } from "@/lib/cast";
import type { HeldAction } from "@/lib/held-actions";

/**
 * Zeiten des Durchgangs. `verdictKeyDelayMs`: So lange nach dem Erscheinen eines Assets gelten seine Urteilstasten (Enter, `X`,
 * `C`) noch nicht; zwei schnelle Enter beurteilten sonst das nächste Asset ungesehen (ADR 0025, Nachtrag). `markDrawMs`: So
 * lange steht ein Urteil mit Fettstift-Zeichen noch auf seinem Asset, während das Zeichen gezogen wird (0,4 s, `index.css`),
 * dann schaltet der Durchgang weiter, und das Zeichen ist mit dem Asset weg; über dem nächsten stünde es wie dessen Urteil
 * (#419). Veränderlich nur für Tests, die ohne Wartezeit urteilen.
 */
export const PASS_TIMING = { verdictKeyDelayMs: 300, markDrawMs: 400 };

export type PassSearch = {
  /** Nur dieser Typ (wie der Filter der Liste). */
  type?: AssetType;
  /** Slug des Assets, an dem der Durchgang steht. */
  at?: string;
};

/** Text aus der Adresse; Zahlen auch, weil der Router `?at=2024` als Zahl liest. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/** Adresse des Durchgangs; Unbekanntes fällt weg. Jeder Schlüssel steht im Ergebnis (siehe `parseCastSearch`). */
export function parsePassSearch(raw: Record<string, unknown>): PassSearch {
  return { type: ASSET_TYPES.find((type) => type === raw.type), at: text(raw.at) };
}

/**
 * Die Reihenfolge wie in der Liste „Neu“ der Projektseite: Gruppen nach Typ, alphabetisch nach ihrem angezeigten Namen
 * (`label`), darin die Reihenfolge des Servers.
 */
export const passOrder = (entries: readonly CastEntry[], label: (type: string) => string) =>
  castGroups(entries, "new", label).flatMap((group) => group.entries);

/** Die Stelle zu `?at=`: das Asset mit diesem Slug, sonst (unbekannt oder nicht mehr neu) das erste. */
export function startIndex(entries: readonly CastEntry[], at: string | undefined): number {
  const index = entries.findIndex((entry) => entry.slug === at);
  return index < 0 ? 0 : index;
}

/**
 * Ein Urteil im Durchgang: `confirmed` (Passt), `repicked` (Nehmen, mit `number`), `none` (Keiner passt) oder `commented`.
 * Die drei ersten gehen über den Rückhalt-Speicher (`actionId`), und `state` folgt dem der Aktion; ein Kommentar ist sofort
 * angekommen.
 */
export type PassMark = {
  verdict: "confirmed" | "repicked" | "none" | "commented";
  number?: number;
  actionId?: number;
  state: HeldAction["state"];
};

export type PassMarks = ReadonlyMap<string, PassMark>;

/** Der Satz zu einem Urteil des Durchgangs („Gewählt: #2“). */
export const markLabel = (t: TFunction, mark: PassMark) =>
  t(`pass.verdict.${mark.verdict}`, { number: mark.number });

/** Hat das Asset ein Urteil? Ein gescheitertes zählt nicht (der Hinweis bietet „Erneut versuchen“). */
export const isJudged = (mark: PassMark | undefined) =>
  mark !== undefined && mark.state !== "failed";

/** Das Urteil zu einer eben zurückgehaltenen Aktion (`useVerdicts`). */
export function markOf(action: Pick<HeldAction, "id" | "kind" | "number" | "state">): PassMark {
  const verdict =
    action.kind === "take"
      ? "repicked"
      : action.kind === "none" || action.kind === "reject"
        ? "none"
        : "confirmed";
  return {
    verdict,
    ...(verdict === "repicked" ? { number: action.number } : {}),
    actionId: action.id,
    state: action.state,
  };
}

/**
 * Gleicht die Urteile mit dem Rückhalt-Speicher ab: Sie folgen dem Zustand ihrer Aktion. Fehlt die Aktion, war sie zuletzt
 * wartend (Rückgängig) oder gescheitert (der Hinweis ist geschlossen), ist das Urteil weg; eine angekommene verschwindet
 * nach ihrem Hinweis, das Urteil bleibt. Ohne Änderung kommt dieselbe Map zurück.
 */
export function reconcileMarks(marks: PassMarks, actions: readonly HeldAction[]): PassMarks {
  let next: Map<string, PassMark> | undefined;
  for (const [assetId, mark] of marks) {
    if (mark.actionId === undefined) continue;
    const action = actions.find((a) => a.id === mark.actionId);
    if (action ? action.state === mark.state : mark.state === "sending" || mark.state === "done") {
      continue;
    }
    next ??= new Map(marks);
    if (action) next.set(assetId, { ...mark, state: action.state });
    else next.delete(assetId);
  }
  return next ?? marks;
}

/**
 * Das nächste Asset ohne Urteil nach `from`, danach von vorn; `undefined`, wenn alle ein Urteil haben (dann folgt die
 * Zusammenfassung).
 */
export function nextOpen(
  entries: readonly CastEntry[],
  marks: PassMarks,
  from: number,
): number | undefined {
  for (let step = 1; step <= entries.length; step++) {
    const index = (from + step) % entries.length;
    const entry = entries[index];
    if (entry && !isJudged(marks.get(entry.assetId))) return index;
  }
  return undefined;
}

/**
 * Was Enter tut: „Passt“ ohne gewählten Kandidaten, mit der Wahl des Laufs der aktuellen Version oder ohne Lauf; mit einem
 * anderen Kandidaten, den man nehmen kann (`takeable`, siehe `canTake`), „#n nehmen“.
 */
export function enterChoice(
  entry: CastEntry,
  selected: number | undefined,
  takeable: (number: number) => boolean,
): { kind: "pass" } | { kind: "take"; number: number } {
  const run = entry.currentRun;
  if (!run || selected === undefined || selected === run.pick || !takeable(selected)) {
    return { kind: "pass" };
  }
  return { kind: "take", number: selected };
}

/**
 * Am Ende: wie viele Urteile welcher Art, was davon an den Agenten geht (alles außer „bestätigt“), in der Reihenfolge, und
 * wie viele Assets ohne Urteil blieben (`unjudged`).
 */
export function passSummary(entries: readonly CastEntry[], marks: PassMarks) {
  const counts = { confirmed: 0, repicked: 0, none: 0, commented: 0 };
  const toAgent: { entry: CastEntry; mark: PassMark }[] = [];
  let unjudged = 0;
  for (const entry of entries) {
    const mark = marks.get(entry.assetId);
    if (!mark || !isJudged(mark)) {
      unjudged += 1;
      continue;
    }
    counts[mark.verdict] += 1;
    if (mark.verdict !== "confirmed") toAgent.push({ entry, mark });
  }
  return { counts, toAgent, judged: entries.length - unjudged, unjudged };
}

/** Der Ton eines Assets im Fortschritt: sein Urteil, ohne Urteil (oder gescheitert) `open`. */
export type ProgressTone = PassMark["verdict"] | "open";

export const progressTone = (mark: PassMark | undefined): ProgressTone =>
  mark && isJudged(mark) ? mark.verdict : "open";

/**
 * Der Zähler unter dem Fortschritt („27 bestätigt · 1 umgewählt · 4 verworfen · 8 kommentiert · 240 offen“): die Urteile
 * in dieser Reihenfolge, nur mit Zahl über 0, „offen“ immer.
 */
export function progressTally(
  entries: readonly CastEntry[],
  marks: PassMarks,
): { tone: ProgressTone; count: number }[] {
  const { counts, unjudged } = passSummary(entries, marks);
  return [
    ...(["confirmed", "repicked", "none", "commented"] as const)
      .map((tone) => ({ tone, count: counts[tone] }))
      .filter((part) => part.count > 0),
    { tone: "open", count: unjudged },
  ];
}

/**
 * Das Fettstift-Zeichen eines Urteils auf der Bühne (ADR 0029, Abschnitt 5): „Passt“ und „Nehmen“ der Ring, „Keiner
 * passt“ das Kreuz; ein Kommentar, ein gescheitertes Urteil und keins tragen keins.
 */
export function verdictMarkKind(mark: PassMark | undefined): "ring" | "cross" | undefined {
  if (!mark || !isJudged(mark)) return undefined;
  if (mark.verdict === "none") return "cross";
  return mark.verdict === "commented" ? undefined : "ring";
}
