// Unterschiede in den Metadaten zweier Versionen für die Vergleichsseite: Prompt und die automatisch
// ausgelesenen Werte aus `version-info`, nur was sich unterscheidet.
import type { Version } from "@kiste/api";
import { autoFacts, FACT_KEYS, type FactKey, promptOf } from "@/lib/version-info";

export type DiffKey = "prompt" | "negativePrompt" | FactKey;
/** Eine Zeile: der Wert in `a` und in `b`; `undefined`, wenn die Version ihn nicht hat. */
export type DiffRow = { key: DiffKey; a?: string; b?: string };

const values = (version: Version, locale?: string): Map<DiffKey, string> => {
  const { prompt, negativePrompt } = promptOf(version);
  const map = new Map<DiffKey, string>(autoFacts(version, locale).map((f) => [f.key, f.value]));
  if (prompt !== undefined) map.set("prompt", prompt);
  if (negativePrompt !== undefined) map.set("negativePrompt", negativePrompt);
  return map;
};

/** Die Zeilen, in denen sich `a` und `b` unterscheiden: erst die Prompts, dann die Werte in der Reihenfolge von `FACT_KEYS`. */
export function versionDiff(a: Version, b: Version, locale?: string): DiffRow[] {
  const [left, right] = [values(a, locale), values(b, locale)];
  const keys: DiffKey[] = ["prompt", "negativePrompt", ...FACT_KEYS];
  return keys
    .map((key) => ({ key, a: left.get(key), b: right.get(key) }))
    .filter((row) => row.a !== row.b);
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
