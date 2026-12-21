// Candidate sets (F-20–F-23, ADR 0020, ADR 0021): the view state in the URL (single view, tile size) and the rules
// behind it (neighbours, favorite, pick, keep, raw set, what "Take" and "+ Keep" may do), without React.
import type { Candidate, CandidateSet } from "@quirkfish/kiste-api";
import type { TFunction } from "i18next";
import { mainFile, viewableImage } from "@/lib/version-info";

/** Grid tile sizes from `sm`: small, medium (default), large. */
export const TILE_SIZES = ["s", "m", "l"] as const;
export type TileSize = (typeof TILE_SIZES)[number];
export const DEFAULT_TILE_SIZE = "m" as const;
/** Up to this many tiles share the full width (most sets); no size choice is needed then. */
export const FILL_TILES = 6;

/**
 * View state in the URL: `c` is the number of the candidate in the single view (without it: the grid), `size` the tile
 * size (without it: medium).
 */
export type CandidateSearch = {
  c?: number;
  size?: Exclude<TileSize, typeof DEFAULT_TILE_SIZE>;
};

/** A change to the state: raw input that `changeCandidateSearch` validates; `undefined` removes the value. */
export type CandidateSearchPatch = { [K in keyof CandidateSearch]?: unknown };

/** Candidate number from the URL: a positive integer (the router reads `?c=5` as a number, other routers as text). */
function candidateNumber(value: unknown) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * State from the URL; unknown and invalid values are dropped (including the old `?mark=`) instead of breaking the page.
 * Every key is present in the result, even as `undefined`: the router merges the URL with the result, and only this way
 * does `undefined` overwrite an invalid raw value.
 */
export function parseCandidateSearch(raw: Record<string, unknown>): CandidateSearch {
  return {
    c: candidateNumber(raw.c),
    size: raw.size === "s" || raw.size === "l" ? raw.size : undefined,
  };
}

/** The new state after a change; invalid and empty values remove the value. */
export function changeCandidateSearch(
  current: CandidateSearch,
  patch: CandidateSearchPatch,
): CandidateSearch {
  return parseCandidateSearch({ ...current, ...patch });
}

/** The tile size in effect. */
export const tileSizeOf = (search: CandidateSearch): TileSize => search.size ?? DEFAULT_TILE_SIZE;

/**
 * The tile highlighted in the grid: the one with the cursor's number, otherwise the next one after it, otherwise the
 * last. Without a cursor it is the first. Returns the index in `list`, `-1` for an empty list.
 */
export function cursorIndex(list: readonly Candidate[], cursor: number | undefined): number {
  if (list.length === 0) return -1;
  if (cursor === undefined) return 0;
  const index = list.findIndex((candidate) => candidate.number >= cursor);
  return index === -1 ? list.length - 1 : index;
}

/** The neighbour of the candidate with number `number` in `list`, by number: `1` the next, `-1` the previous. */
export const adjacent = (list: readonly Candidate[], number: number, direction: 1 | -1) =>
  direction > 0
    ? list.find((candidate) => candidate.number > number)
    : list.findLast((candidate) => candidate.number < number);

/**
 * What a set knows about its candidates (ADR 0020, ADR 0021): the agent's favorite, the pick, the decision, the target
 * with the version of the pick there (`target.version`) and its current one (`target.currentVersion`), and whether it is
 * a raw set (`raw`).
 */
export type SetChoices = Pick<CandidateSet, "favorite" | "pick" | "decision" | "target" | "raw">;

/**
 * What a tile shows: `favorite` (the agent's favorite), `isPick` (the set's pick; before a decision that is the
 * favorite), `picked` (the pick after a human's `picked` decision: only then is it called "Picked", ADR 0021),
 * `rejected` (the pick after "None fits", its version is rejected), `current` (the pick's version is the target's
 * current one), `unbuilt` (in a raw set the agent has not yet built a version of the target from the candidate), `kept`
 * (kept as an asset of its own, with ref) and `keeping` ("+ Keep" is still pending).
 */
export type CandidateState = {
  favorite: boolean;
  isPick: boolean;
  picked: boolean;
  rejected: boolean;
  current: boolean;
  unbuilt: boolean;
  kept: boolean;
  keeping: boolean;
};

export function candidateState(
  set: SetChoices,
  candidate: Candidate,
  keeping: ReadonlySet<number> = new Set(),
): CandidateState {
  const isPick = set.pick === candidate.number;
  // Without a visible target `targetVersion` is missing too; the set itself knows no better then.
  const unbuilt = set.raw && candidate.targetVersion === null;
  return {
    favorite: set.favorite === candidate.number,
    isPick,
    picked: isPick && set.decision?.kind === "picked",
    rejected: isPick && set.decision?.kind === "none",
    // Without a visible target (it now lives in another project) the view cannot know; "Take" would not work there
    // anyway (`target_moved`), so the pick counts as current. An unbuilt pick has no version in the target.
    current:
      isPick &&
      !unbuilt &&
      (set.target === null || set.target.version === set.target.currentVersion),
    unbuilt,
    kept: candidate.promoted !== null,
    keeping: keeping.has(candidate.number) && candidate.promoted === null,
  };
}

/**
 * "Take" makes a candidate's version the target's current one (ADR 0021). It works on every candidate except the pick,
 * and on the pick when its version is not (or no longer) the current one: a later upload or another run displaced it,
 * "Take" brings it back. In a raw set "Take" only makes an unbuilt candidate the pick (the agent then builds it); so there
 * is nothing to take on an unbuilt pick.
 */
export const canTake = (state: CandidateState) =>
  !state.isPick || (!state.current && !state.unbuilt);

/**
 * Is the pick of a `picked` decision in a raw set still unbuilt (ADR 0021)? Then the target stays as it is until the
 * agent has built a new version from it. `decision.pick` is missing when the target is hidden; then the view cannot know.
 */
export const awaitsBuild = (set: Pick<CandidateSet, "raw" | "decision">) =>
  set.raw && set.decision?.kind === "picked" && set.decision.pick?.version === null;

/**
 * For Take and Fits: if the next entry moved up right away, the second click of a double click (`detail` 2) would hit it
 * at the same spot and decide it unseen. On the set's page you stay put (ADR 0021); there the second click would only
 * replace the action just held. The keyboard clicks with `detail` 0.
 */
export const firstClickOnly = (handler: () => void) => (event: { detail: number }) => {
  if (event.detail <= 1) handler();
};

/** "+ Keep" works on every candidate except the pick and those already kept, including a displaced favorite. */
export const canKeep = (state: CandidateState) => !state.isPick && !state.kept && !state.keeping;

/** The name under which "+ Keep" creates the new asset: the main file's name without extension. */
export function keepName(candidate: Candidate) {
  const file = mainFile(candidate)?.path.split("/").at(-1) ?? "";
  const name = file.includes(".") ? file.slice(0, file.lastIndexOf(".")) : file;
  return name.trim() || `#${candidate.number}`;
}

/** The main file's name as the tile shows it. */
export const fileName = (candidate: Candidate) => mainFile(candidate)?.path.split("/").at(-1) ?? "";

/** How many times at most the view polls for thumbnails the server is still generating (every 3 s, so about two minutes). */
export const THUMBNAIL_POLLS = 40;

/**
 * Are image candidates still missing their thumbnails? They are generated by a job after creation; while that runs, the
 * view polls. Candidates that are not images never get one and do not count.
 */
export const awaitsThumbnails = (candidates: readonly Candidate[]) =>
  candidates.some((candidate) => candidate.thumbnailSha256 === null && viewableImage(candidate));

/**
 * Accessible name of a candidate: number and what the tile shows, e.g. "Candidate 12, agent's favorite, Picked".
 * "Picked" and "Rejected" only after a decision (ADR 0021); before that only "agent's favorite".
 */
export const candidateLabel = (t: TFunction, candidate: Candidate, state: CandidateState) =>
  [
    t("sets.candidate", { number: candidate.number }),
    state.favorite && t("sets.badge.favorite"),
    state.picked && t("sets.badge.picked"),
    state.rejected && t("sets.badge.rejected"),
    state.kept && t("sets.badge.kept"),
    state.keeping && t("sets.badge.keeping"),
  ]
    .filter(Boolean)
    .join(", ");

/**
 * The name a viewer's stage carries (image, 3D, flipbook): the asset's name; in a candidate set also the candidate
 * ("Candidate 3 of Hull run"), because every candidate shows on the same stage under the set's name.
 */
export const stageName = (
  t: TFunction,
  asset: { name: string; kind?: string },
  version: { number: number },
) =>
  asset.kind === "candidate_set"
    ? t("sets.origin.candidate", { number: version.number, name: asset.name })
    : asset.name;
