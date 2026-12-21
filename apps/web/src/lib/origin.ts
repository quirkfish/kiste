// Provenance chain across runs (ADR 0014): "Run 1 → #17 → Run 2". The server only names each set's direct predecessors
// (`derivedFrom`); further back is followed by reading the same for that set. No React.
import type { CandidateSet } from "@quirkfish/kiste-api";

/** A candidate a set came from, with its current name and the reference of its set. */
export type Origin = CandidateSet["derivedFrom"][number];

/** A set and the candidates from it that the next stage came from. */
export type OriginStep = { assetId: string; ref: string; name: string; numbers: number[] };

/** The chain shows at most this many stages (one call per stage beyond the first). */
export const ORIGIN_LEVELS = 5;

/** The predecessors grouped by set, in order of first occurrence; a candidate counts once. */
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
 * The chain behind the direct predecessors (`direct`), oldest stage first. Further back the chain follows a stage's first
 * set: `load` reads its predecessors (one call per stage), at most `ORIGIN_LEVELS` stages in total. If a call fails (no
 * access, deleted) or a set occurs again, the chain ends there with what it has.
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
