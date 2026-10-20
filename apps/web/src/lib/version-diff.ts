// Unterschiede in den Metadaten zweier Versionen für die Vergleichsseite: Prompt und die automatisch
// ausgelesenen Werte aus `version-info`, nur was sich unterscheidet.
import type { Version } from "@kiste/api";
import { autoFacts, FACT_KEYS, type FactKey, mainFile, promptOf, seedOf } from "@/lib/version-info";

export type DiffKey = "prompt" | "negativePrompt" | FactKey;
/** Eine Zeile: der Wert in `a` und in `b`; `undefined`, wenn die Version ihn nicht hat. */
export type DiffRow = { key: DiffKey; a?: string; b?: string };

const values = (version: Version, locale?: string): Map<DiffKey, string> => {
  const { prompt, negativePrompt } = promptOf(version);
  const map = new Map<DiffKey, string>(autoFacts(version, locale).map((f) => [f.key, f.value]));
  // Der Seed, den ein Agent in der Herkunft setzt, geht dem aus der Datei vor (wie in `seedOf`).
  const seed = seedOf(version);
  if (seed !== undefined) map.set("seed", seed);
  if (prompt !== undefined) map.set("prompt", prompt);
  if (negativePrompt !== undefined) map.set("negativePrompt", negativePrompt);
  return map;
};

/**
 * Die Zeilen, in denen sich `a` und `b` unterscheiden: erst die Prompts, dann die Werte in der Reihenfolge von `FACT_KEYS`.
 * Die Dateigröße vergleicht sie in Bytes, nicht als Text: „2 KB“ ist 2.048 und 2.049 Byte zugleich. Sehen beide Seiten
 * gleich aus, stehen die Bytes dabei, damit die Zeile nicht zwei gleiche Werte als Unterschied zeigt.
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
 * Kürzt `text` auf höchstens `max` UTF-16-Einheiten, ohne ein Zeichen zu zerreißen, das aus zwei Einheiten
 * besteht (Emoji): Ein halbes Zeichen erschiene als „�“.
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const high = text.charCodeAt(max - 1);
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? max - 1 : max);
}
