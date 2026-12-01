// The versions chosen on the compare page. They live in the URL (`?a=3&b=5`) so a comparison can be shared and the
// back button returns to the previous one.
import { parseVersionNumber } from "@/lib/asset-version";

export type CompareSearch = {
  /** Version number of the left (or top) side. */
  a?: number;
  /** Version number of the right (or bottom) side. */
  b?: number;
};

/**
 * State from the URL; invalid values are dropped and the page then asks for the missing version. The same version twice
 * is no comparison: `b` is dropped, `a` stays. Every key is present in the result, even as `undefined` (see
 * `parseVersionSearch`).
 */
export function parseCompareSearch(raw: Record<string, unknown>): CompareSearch {
  const a = parseVersionNumber(raw.a);
  const b = parseVersionNumber(raw.b);
  return { a, b: b === a ? undefined : b };
}

/** The URL of a comparison of two chosen versions: the older one on the left, the newer one on the right. */
export const compareSearch = (first: number, second: number): Required<CompareSearch> => ({
  a: Math.min(first, second),
  b: Math.max(first, second),
});
