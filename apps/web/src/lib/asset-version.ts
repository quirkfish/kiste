// Zustand der Asset-Seite in der Adresse: die angezeigte Version (`?v=3`), damit Links auf eine bestimmte Version teilbar
// sind und die Zurück-Taste zur vorigen Version führt; der offene Reiter (`?tab=versions`) und ein Thread, zu dem die
// Seite springt (`?thread=<id>`, öffnet „Kommentare“).

/** Die Reiter rechts neben der Bühne (ADR 0029); der erste ist der Standard. */
export const ASSET_TABS = ["details", "versions", "comments"] as const;
export type AssetTab = (typeof ASSET_TABS)[number];

export type VersionSearch = {
  /** Versionsnummer; ohne Angabe zeigt die Seite die aktuelle Version. */
  v?: number;
  /** Der offene Reiter; ohne Angabe „Details“ (außer `thread` steht da). */
  tab?: AssetTab;
  /** Ein Kommentar-Thread (ID des Wurzelkommentars): Die Seite öffnet „Kommentare“ und springt zu ihm. */
  thread?: string;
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

/** Der Reiter aus der Adresse; „Details“ ist der Standard und steht nicht in der Adresse, Unbekanntes fällt weg. */
function parseTab(raw: unknown): AssetTab | undefined {
  return ASSET_TABS.find((tab) => tab !== "details" && tab === raw);
}

/** IDs der Kommentare sind kurze Zeichenfolgen aus Buchstaben, Ziffern, `-` und `_`; alles andere fällt weg. */
function parseThread(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[\w-]{1,64}$/.test(raw) ? raw : undefined;
}

/**
 * Zustand aus der Adresse; Unbekanntes und Ungültiges fällt weg, statt die Seite zu brechen. Jeder Schlüssel
 * steht im Ergebnis, auch als `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so
 * überschreibt der Wert `undefined` einen ungültigen Rohwert (siehe `parseAssetSearch`).
 */
export function parseVersionSearch(raw: Record<string, unknown>): VersionSearch {
  return { v: parseVersionNumber(raw.v), tab: parseTab(raw.tab), thread: parseThread(raw.thread) };
}

/**
 * Der Reiter, den die Seite zeigt: bei einem Thread „Kommentare“ (er gewinnt auch gegen einen anderen Reiter, sonst stünde
 * er verborgen), sonst der aus der Adresse, sonst „Details“.
 */
export const shownTab = ({ tab, thread }: Pick<VersionSearch, "tab" | "thread">): AssetTab =>
  thread ? "comments" : (tab ?? "details");

/**
 * Die Adresse nach einem Wechsel der Version auf derselben Seite (Versionsleiste, `j`/`k`): Der gezeigte Reiter bleibt und
 * steht danach ausdrücklich da, denn der Sprung zu einem Thread gehörte zur vorigen Version und fällt weg.
 */
export const versionSearch = (prev: VersionSearch, v: number): VersionSearch => {
  const tab = shownTab(prev);
  return { ...prev, v, tab: tab === "details" ? undefined : tab, thread: undefined };
};
