// Gewählte Versionen der Vergleichsseite. Sie stehen in der Adresse (`?a=3&b=5`), damit ein Vergleich
// teilbar ist und die Zurück-Taste zum vorigen führt.
import { parseVersionNumber } from "@/lib/asset-version";

export type CompareSearch = {
  /** Versionsnummer der linken (bzw. oberen) Seite. */
  a?: number;
  /** Versionsnummer der rechten (bzw. unteren) Seite. */
  b?: number;
};

/**
 * Zustand aus der Adresse; Ungültiges fällt weg, die Seite fragt dann nach der fehlenden Version. Dieselbe
 * Version zweimal ist kein Vergleich: `b` fällt weg, `a` bleibt. Jeder Schlüssel steht im Ergebnis, auch als
 * `undefined` (siehe `parseVersionSearch`).
 */
export function parseCompareSearch(raw: Record<string, unknown>): CompareSearch {
  const a = parseVersionNumber(raw.a);
  const b = parseVersionNumber(raw.b);
  return { a, b: b === a ? undefined : b };
}

/** Die Adresse eines Vergleichs zweier gewählter Versionen: die ältere links, die neuere rechts. */
export const compareSearch = (first: number, second: number): Required<CompareSearch> => ({
  a: Math.min(first, second),
  b: Math.max(first, second),
});
