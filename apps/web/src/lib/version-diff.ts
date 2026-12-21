// Differences in the metadata of two versions for the compare page: prompt and the automatically extracted values from
// `version-info`, only what differs.
import type { Version } from "@quirkfish/kiste-api";
import { autoFacts, FACT_KEYS, type FactKey, mainFile, promptOf, seedOf } from "@/lib/version-info";

export type DiffKey = "prompt" | "negativePrompt" | FactKey;
/** One row: the value in `a` and in `b`; `undefined` if the version does not have it. */
export type DiffRow = { key: DiffKey; a?: string; b?: string };

const values = (version: Version, locale?: string): Map<DiffKey, string> => {
  const { prompt, negativePrompt } = promptOf(version);
  const map = new Map<DiffKey, string>(autoFacts(version, locale).map((f) => [f.key, f.value]));
  // The seed an agent sets in the provenance takes precedence over the one from the file (as in `seedOf`).
  const seed = seedOf(version);
  if (seed !== undefined) map.set("seed", seed);
  if (prompt !== undefined) map.set("prompt", prompt);
  if (negativePrompt !== undefined) map.set("negativePrompt", negativePrompt);
  return map;
};

/**
 * The rows in which `a` and `b` differ: first the prompts, then the values in the order of `FACT_KEYS`. File size is
 * compared in bytes, not as text: "2 KB" is both 2,048 and 2,049 bytes. If both sides look the same, the bytes are added
 * so the row does not show two equal values as a difference.
 */
export function versionDiff(a: Version, b: Version, locale?: string): DiffRow[] {
  const [left, right] = [values(a, locale), values(b, locale)];
  const bytes = [mainFile(a)?.size, mainFile(b)?.size];
  const keys: DiffKey[] = ["prompt", "negativePrompt", ...FACT_KEYS];
  return keys
    .map((key): DiffRow => ({ key, a: left.get(key), b: right.get(key) }))
    .filter((row) => (row.key === "size" ? bytes[0] !== bytes[1] : row.a !== row.b))
    .map((row) => {
      if (row.key !== "size" || row.a !== row.b) return row;
      const exact = (size: number | undefined) =>
        size === undefined
          ? undefined
          : `${row.a} (${new Intl.NumberFormat(locale).format(size)} B)`;
      return { ...row, a: exact(bytes[0]), b: exact(bytes[1]) };
    });
}

/**
 * Shortens `text` to at most `max` UTF-16 units without splitting a character made of two units (emoji): half a
 * character would appear as "�".
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const high = text.charCodeAt(max - 1);
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max);
}
