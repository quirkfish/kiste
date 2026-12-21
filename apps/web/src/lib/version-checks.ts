// Self-checks (`metadata.checks`) and "superseded" intermediate states on the web, without React. The shape of the checks
// and the comparison are defined by `@kiste/core/checks` (browser-safe, without Zod); panel and badges live in
// `components/asset-detail/checks-panel.tsx`.
import type { Version } from "@quirkfish/kiste-api";

export {
  type Check,
  type CheckChange,
  type CheckComparison,
  checksOf,
  checksSummary,
  compareChecks,
} from "@kiste/core/checks";

/** The previous version: the one with the next lower number; `undefined` for the first. */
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
 * Has a newer current version superseded this one? Then the number of the current one, otherwise `undefined`. This only
 * applies to an asset's intermediate states (`draft`, `review`): approved and rejected versions are decided, the current
 * one is not superseded, and neither is one newer than the current one (after "Mark as current"). Display only, not a
 * status of its own.
 */
export function supersededBy(
  asset: { kind: string; currentVersion: number | null },
  version: Pick<Version, "number" | "status">,
): number | undefined {
  const current = asset.currentVersion;
  if (asset.kind !== "asset" || current === null || version.number >= current) return undefined;
  return version.status === "draft" || version.status === "review" ? current : undefined;
}
