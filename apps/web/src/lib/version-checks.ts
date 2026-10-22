// Selbstprüfung (`metadata.checks`) und „überholte“ Zwischenstände im Web, ohne React. Die Form der Checks und den
// Vergleich bestimmt `@kiste/core/checks` (browserfest, ohne Zod); Panel und Marken stehen unter
// `components/asset-detail/checks-panel.tsx`.
import type { Version } from "@kiste/api";

export {
  type Check,
  type CheckChange,
  type CheckComparison,
  checksOf,
  checksSummary,
  compareChecks,
} from "@kiste/core/checks";

/** Die Vorversion: die mit der nächstkleineren Nummer; `undefined` bei der ersten. */
export function previousVersion<V extends Pick<Version, "number">>(
  versions: readonly V[],
  number: number,
): V | undefined {
  let previous: V | undefined;
  for (const version of versions) {
    if (version.number < number && (!previous || version.number > previous.number)) {
      previous = version;
    }
  }
  return previous;
}

/**
 * Hat eine neuere aktuelle Version diese abgelöst? Dann die Nummer der aktuellen, sonst `undefined`. Das gilt nur für
 * Zwischenstände (`draft`, `review`) eines Assets: Freigegebene und verworfene Versionen sind entschieden, die aktuelle
 * ist nicht überholt, und eine neuere als die aktuelle (nach „Als aktuell markieren“) auch nicht. Reine Anzeige, kein
 * eigener Status.
 */
export function supersededBy(
  asset: { kind: string; currentVersion: number | null },
  version: Pick<Version, "number" | "status">,
): number | undefined {
  const current = asset.currentVersion;
  if (asset.kind !== "asset" || current === null || version.number >= current) return undefined;
  return version.status === "draft" || version.status === "review" ? current : undefined;
}
