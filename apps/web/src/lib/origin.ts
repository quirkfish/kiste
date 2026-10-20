// Herkunftskette zwischen Läufen (ADR 0014): „Lauf 1 → #17 → Lauf 2“. Der Server nennt je Set nur seine direkten
// Vorgänger (`derivedFrom`); weiter zurück folgt, wer dasselbe für jenes Set liest. Ohne React.
import type { CandidateSet } from "@kiste/api";

/** Ein Kandidat, aus dem ein Set hervorging, mit heutigem Namen und Referenz seines Sets. */
export type Origin = CandidateSet["derivedFrom"][number];

/** Ein Set und die Kandidaten daraus, aus denen die nächste Stufe hervorging. */
export type OriginStep = { assetId: string; ref: string; name: string; numbers: number[] };

/** So viele Stufen zeigt die Kette höchstens (ein Aufruf je Stufe über die erste hinaus). */
export const ORIGIN_LEVELS = 5;

/** Die Vorgänger nach Set gruppiert, in der Reihenfolge des ersten Vorkommens; ein Kandidat zählt einmal. */
export function groupOrigins(origins: readonly Origin[]): OriginStep[] {
  const steps = new Map<string, OriginStep>();
  for (const { assetId, ref, name, number } of origins) {
    const step = steps.get(assetId) ?? { assetId, ref, name, numbers: [] };
    if (!step.numbers.includes(number)) step.numbers.push(number);
    steps.set(assetId, step);
  }
  return [...steps.values()];
}

/**
 * Die Kette hinter den direkten Vorgängern (`direct`), die älteste Stufe zuerst. Weiter zurück folgt die Kette dem ersten
 * Set einer Stufe: `load` liest dessen Vorgänger (ein Aufruf je Stufe), höchstens `ORIGIN_LEVELS` Stufen insgesamt.
 * Scheitert ein Aufruf (kein Zugriff, gelöscht) oder kommt ein Set noch einmal vor, endet die Kette dort mit dem, was da ist.
 */
export async function originLevels(
  direct: readonly Origin[],
  load: (assetId: string) => Promise<readonly Origin[]>,
): Promise<OriginStep[][]> {
  const levels: OriginStep[][] = [];
  const seen = new Set<string>();
  let step = groupOrigins(direct);
  while (step.length > 0 && !step.some((s) => seen.has(s.assetId))) {
    levels.unshift(step);
    for (const s of step) seen.add(s.assetId);
    const first = step[0];
    if (!first || levels.length >= ORIGIN_LEVELS) break;
    try {
      step = groupOrigins(await load(first.assetId));
    } catch {
      break;
    }
  }
  return levels;
}
