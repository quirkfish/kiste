// Besetzung eines Projekts (ADR 0025, Abschnitt 1): Zustand der Ansicht in der Adresse, die Schalter, die Gruppen der
// geladenen Einträge und der Satz zum Stand einer Zeile. Die Darstellung steht unter `components/cast/`.
import type { components } from "@kiste/api";
import {
  ASSET_TYPES,
  type AssetType,
  CAST_STATES,
  type CastState,
  USAGE_DEFAULT_CONSUMER,
} from "@kiste/core";

export type Cast = components["schemas"]["Cast"];
export type CastEntry = components["schemas"]["CastEntry"];
export type CastCounts = Cast["counts"];
export type CastRun = NonNullable<CastEntry["currentRun"]>;

/** Ein Schalter über der Liste: ein Zustand oder „Alle“. */
export type CastView = CastState | "all";

export type CastSearch = {
  /** Der gewählte Schalter; ohne Angabe gilt der erste nicht leere Zustand (`defaultCastState`). */
  state?: CastView;
  /** Nur dieser Typ; der Server filtert danach, auch die Zahlen. */
  type?: AssetType;
  /** Die aufgeklappte Zeile (Slug des Assets bzw. Sets). */
  open?: string;
};

/** Text aus der Adresse; Zahlen auch, weil der Router `?open=2024` als Zahl liest. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/**
 * Zustand aus der Adresse; Unbekanntes fällt weg, statt die Seite zu brechen. Jeder Schlüssel steht im Ergebnis, auch als
 * `undefined`: Der Router führt die Adresse mit dem Ergebnis zusammen, nur so überschreibt `undefined` einen ungültigen Rohwert.
 */
export function parseCastSearch(raw: Record<string, unknown>): CastSearch {
  return {
    state: raw.state === "all" ? "all" : CAST_STATES.find((state) => state === raw.state),
    type: ASSET_TYPES.find((type) => type === raw.type),
    open: text(raw.open),
  };
}

/**
 * Die Zustände mit Schalter, in der Rangfolge. Ohne Abgleich (`kiste sync` nie gelaufen) gibt es statt der drei
 * Spiel-Zustände nur „Bestand“: Dann ist jedes Asset `never`, und dieser Schalter heißt so.
 */
export function shownStates(synced: boolean): readonly CastState[] {
  return synced ? CAST_STATES : ["waiting", "new", "needed", "never"];
}

/** Vorgewählt ist der erste nicht leere Zustand in der Rangfolge; ist alles leer, „Alle“. */
export function defaultCastState(counts: CastCounts, synced: boolean): CastView {
  return shownStates(synced).find((state) => counts[state] > 0) ?? "all";
}

/**
 * Der Pfad im Spiel, wie Kiste ihn zeigt (ADR 0026, Nr. 4): der Verbraucher davor („kritzel-spiel · sfx/boom.wav“), wenn er
 * nicht `default` heißt oder das Asset Zeilen mehrerer Verbraucher hat (`several`; Projektseite und Durchgang:
 * `usage.consumers > 1`, siehe `castUsageLabel`).
 */
export function usageLabel(path: string, consumer: string | null, several = false): string {
  const shown = consumer !== null && (several || consumer !== USAGE_DEFAULT_CONSUMER);
  return shown ? `${consumer} · ${path}` : path;
}

/** Die gezeigte Zeile der Besetzung als Pfad im Spiel (`usageLabel`); `null` ohne Pfad. */
export function castUsageLabel(usage: CastEntry["usage"]): string | null {
  return usage.path === null ? null : usageLabel(usage.path, usage.consumer, usage.consumers > 1);
}

/** Das Verzeichnis eines Pfads im Spiel (`assets/sfx/boom.wav` → `assets/sfx`); im Wurzelverzeichnis und ohne Pfad leer. */
export function usageDir(path: string | null): string {
  if (!path) return "";
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Wonach ein Zustand gruppiert: im Spiel und nicht mehr im Spiel nach dem Ordner im Spiel, sonst nach Typ. */
export const groupsByDir = (state: CastState) => state === "in_game" || state === "left_game";

export type CastGroup = { key: string; entries: CastEntry[] };

/**
 * Die geladenen Einträge eines Zustands in Gruppen: nach dem Verzeichnis von `usage.path` (`groupsByDir`), sonst nach Typ.
 * Die Gruppen stehen alphabetisch nach ihrem angezeigten Namen (`label`, ohne Angabe der Schlüssel), darin bleibt die
 * Reihenfolge des Servers. Weitere Seiten fügen sich so in die vorhandenen Gruppen ein.
 */
export function castGroups(
  entries: readonly CastEntry[],
  state: CastState,
  label: (key: string) => string = (key) => key,
): CastGroup[] {
  const byKey = new Map<string, CastEntry[]>();
  for (const entry of entries) {
    const key = groupsByDir(state) ? usageDir(entry.usage.path) : entry.type;
    const list = byKey.get(key) ?? [];
    list.push(entry);
    byKey.set(key, list);
  }
  return [...byKey]
    .map(([key, list]) => ({ key, entries: list }))
    .sort((a, b) => label(a.key).localeCompare(label(b.key)));
}

/** Der Satz zum Stand einer Zeile ohne Zeit und Läufe; `key` unter `cast.stand.*`. */
export type Stand =
  | { key: "replaces"; values: { version: number } }
  | { key: "notYetInGame" }
  | { key: "gameUses"; values: { game: number; current: number } }
  | { key: "until"; values: { until: string }; deletion: boolean };

/**
 * Was die Zeile über den Stand sagt (ADR 0025): Neues, das nie im Spiel war, ist „noch nicht im Spiel“, sonst ersetzt es
 * „Bisher“ (`compareVersion`); nutzt das Spiel eine andere als die aktuelle Version, steht das da (der Server zeigt eine
 * Zeile, die zurückliegt, vor den übrigen, #379: so genügt die gezeigte Zeile, gleich wie die Verbraucher heißen); nicht mehr im Spiel
 * „bis 19.11. im Spiel“, mit Löschvorschlag. Sonst nichts. Ohne Abgleich (`synced` falsch) weiß Kiste nicht, was im Spiel
 * ist: Dann fehlt „noch nicht im Spiel“ (ADR 0025, Nachtrag).
 */
export function standOf(entry: CastEntry, synced: boolean): Stand | undefined {
  const { usage } = entry;
  if (entry.state === "new") {
    if (usage.state === "never" && synced) return { key: "notYetInGame" };
    if (entry.compareVersion !== null) {
      return { key: "replaces", values: { version: entry.compareVersion } };
    }
  }
  if (usage.state === "left_game" && usage.until) {
    return { key: "until", values: { until: usage.until }, deletion: entry.deletionSuggested };
  }
  if (
    usage.state === "in_game" &&
    usage.version !== null &&
    entry.currentVersion !== null &&
    usage.version !== entry.currentVersion
  ) {
    return { key: "gameUses", values: { game: usage.version, current: entry.currentVersion } };
  }
  return undefined;
}
