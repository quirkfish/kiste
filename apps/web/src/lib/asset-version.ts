// Angezeigte Version der Asset-Detailseite. Sie steht in der Adresse (`?v=3`), damit Links auf eine
// bestimmte Version teilbar sind und die Zurück-Taste zur vorigen Version führt.

export type VersionSearch = {
  /** Versionsnummer; ohne Angabe zeigt die Seite die aktuelle Version. */
  v?: number;
};

/**
 * Eine Versionsnummer aus der Adresse; `undefined` für alles, was keine ganze Zahl ab 1 ist. `?v=3` liest der
 * Router als Zahl, `?v=03` als Text; Schreibweisen wie `0x10` oder `1e1` gelten nicht.
 */
export function parseVersionNumber(raw: unknown): number | undefined {
  const n =
    typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel
 * steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert (siehe `parseAssetSearch`).
 */
export function parseVersionSearch(raw: Record<string, unknown>): VersionSearch {
  return { v: parseVersionNumber(raw.v) };
}
