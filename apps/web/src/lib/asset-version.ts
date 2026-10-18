// Angezeigte Version der Asset-Detailseite. Sie steht in der Adresse (`?v=3`), damit Links auf eine
// bestimmte Version teilbar sind und die Zurück-Taste zur vorigen Version führt.

export type VersionSearch = {
  /** Versionsnummer; ohne Angabe zeigt die Seite die aktuelle Version. */
  v?: number;
};

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel
 * steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert (siehe `parseAssetSearch`).
 */
export function parseVersionSearch(raw: Record<string, unknown>): VersionSearch {
  // `?v=3` liest der Router als Zahl, `?v=03` als Text.
  const v = typeof raw.v === "number" || typeof raw.v === "string" ? Number(raw.v) : Number.NaN;
  return { v: Number.isSafeInteger(v) && v >= 1 ? v : undefined };
}
