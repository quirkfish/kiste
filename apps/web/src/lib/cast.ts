// A project's cast (ADR 0025, section 1): view state in the URL, the toggles, the groups of the loaded entries and the
// sentence about a row's state. The rendering lives in `components/cast/`.

import {
  ASSET_TYPES,
  type AssetType,
  CAST_STATES,
  type CastState,
  USAGE_DEFAULT_CONSUMER,
} from "@kiste/core";
import type { components } from "@quirkfish/kiste-api";

export type Cast = components["schemas"]["Cast"];
export type CastEntry = components["schemas"]["CastEntry"];
export type CastCounts = Cast["counts"];
export type CastRun = NonNullable<CastEntry["currentRun"]>;

/** A toggle above the list: a state or "All". */
export type CastView = CastState | "all";

export type CastSearch = {
  /** The selected toggle; without it the first non-empty state applies (`defaultCastState`). */
  state?: CastView;
  /** Only this type; the server filters by it, the counts too. */
  type?: AssetType;
  /** The expanded row (slug of the asset or set). */
  open?: string;
};

/** Text from the URL; numbers too, because the router reads `?open=2024` as a number. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/**
 * State from the URL; unknown values are dropped instead of breaking the page. Every key is present in the result, even
 * as `undefined`: the router merges the URL with the result, and only this way does `undefined` overwrite an invalid raw value.
 */
export function parseCastSearch(raw: Record<string, unknown>): CastSearch {
  return {
    state: raw.state === "all" ? "all" : CAST_STATES.find((state) => state === raw.state),
    type: ASSET_TYPES.find((type) => type === raw.type),
    open: text(raw.open),
  };
}

/**
 * The states with a toggle, in ranking order. Without a sync (`kiste sync` never ran) there is only "Inventory" instead
 * of the three in-game states: then every asset is `never`, and this toggle is called that.
 */
export function shownStates(synced: boolean): readonly CastState[] {
  return synced ? CAST_STATES : ["waiting", "new", "needed", "never"];
}

/** Preselected is the first non-empty state in ranking order; if all are empty, "All". */
export function defaultCastState(counts: CastCounts, synced: boolean): CastView {
  return shownStates(synced).find((state) => counts[state] > 0) ?? "all";
}

/**
 * The path in the game as Kiste shows it (ADR 0026, no. 4): prefixed by the consumer ("moonbase-game · sfx/boom.wav")
 * when it is not called `default` or the asset has rows from several consumers (`several`; project page and pass:
 * `usage.consumers > 1`, see `castUsageLabel`).
 */
export function usageLabel(path: string, consumer: string | null, several = false): string {
  const shown = consumer !== null && (several || consumer !== USAGE_DEFAULT_CONSUMER);
  return shown ? `${consumer} · ${path}` : path;
}

/** The cast row shown, as a path in the game (`usageLabel`); `null` without a path. */
export function castUsageLabel(usage: CastEntry["usage"]): string | null {
  return usage.path === null ? null : usageLabel(usage.path, usage.consumer, usage.consumers > 1);
}

/** The directory of a path in the game (`assets/sfx/boom.wav` → `assets/sfx`); empty in the root directory and without a path. */
export function usageDir(path: string | null): string {
  if (!path) return "";
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** What a state groups by: in game and no longer in game by the folder in the game, otherwise by type. */
export const groupsByDir = (state: CastState) => state === "in_game" || state === "left_game";

export type CastGroup = { key: string; entries: CastEntry[] };

/**
 * The loaded entries of a state in groups: by the directory of `usage.path` (`groupsByDir`), otherwise by type. Groups
 * are sorted alphabetically by their displayed name (`label`, otherwise the key), and within them the server's order
 * stays. Further pages thus slot into the existing groups.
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

/** The sentence about a row's state without time and runs; `key` under `cast.stand.*`. */
export type Stand =
  | { key: "replaces"; values: { version: number } }
  | { key: "notYetInGame" }
  | { key: "gameUses"; values: { game: number; current: number } }
  | { key: "until"; values: { until: string }; deletion: boolean };

/**
 * What the row says about the state (ADR 0025): something new that was never in game is "not in game yet", otherwise it
 * replaces "Before" (`compareVersion`); if the game uses a version other than the current one, that is shown (the server
 * shows a row that lags behind before the others, so the row shown is enough, whatever the consumers are called); no
 * longer in game is "in game until 19.11.", with a deletion suggestion. Otherwise nothing. Without a sync (`synced`
 * false) Kiste does not know what is in game: then "not in game yet" is omitted (ADR 0025, addendum).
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
