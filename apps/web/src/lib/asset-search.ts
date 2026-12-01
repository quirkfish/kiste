// Filters, search term and sort order of the asset view. They live in the URL so views can be shared and the back
// button restores them.
import {
  ASSET_KINDS,
  ASSET_TYPES,
  type AssetKind,
  type AssetType,
  normalizeTag,
  SEARCH_MATCHES,
  SEARCH_SORTS,
  type SearchMatch,
  type SearchSort,
  USAGE_STATES,
  type UsageState,
  VERSION_STATUSES,
  type VersionStatus,
} from "@kiste/core";

export type AssetSearch = {
  q?: string;
  /**
   * Only assets of this project (slug), set via the projects in the sidebar. It is not a filter of the filter bar
   * (`FILTER_KEYS`): it is not counted, and "Reset filters" keeps it. The project view `/p/<slug>` has its project in the
   * path, and that takes precedence.
   */
  project?: string;
  /**
   * Only assets or only candidate sets. Without it the library shows both in one list (`kind=any` in the API); the
   * project view has its own tab for sets and asks for assets only.
   */
  kind?: AssetKind;
  type?: AssetType;
  /** Status of the current version; sets (`kind`) have none (ADR 0006), so it is dropped there. */
  status?: VersionStatus;
  /** Also matches sub-tags: `style` finds `style/lowpoly`. */
  tag?: string;
  /** Handle (or ID) of the person or agent who created the current version. */
  creator?: string;
  /** Created from / until, as `YYYY-MM-DD` (UTC days). */
  from?: string;
  to?: string;
  sort?: SearchSort;
  /**
   * How several search words combine. With a search term one is enough (OR, the on-demand search); the URL only holds
   * the deviation, `all` (every word must occur).
   */
  match?: SearchMatch;
  /** Only assets with open comments. */
  openComments?: true;
  /** "In game" (ADR 0023); assets only, dropped for sets. */
  inGame?: UsageState;
  /** Show archived assets. */
  archived?: true;
  /** Only the trash (ADR 0024); takes precedence over `archived`. */
  trash?: true;
  /** Only assets with a deletion suggestion (ADR 0024). */
  deletionSuggested?: true;
  /** Show rejected assets: the library hides them by default (with "Approved first" they sort last). */
  withRejected?: true;
  /** Show a table instead of a grid (default: grid, where audio can be seen and heard). */
  view?: "list";
};

/** A change to the state: raw input that `changeAssetSearch` validates; `undefined` removes the value. */
export type SearchPatch = { [K in keyof AssetSearch]?: unknown };

/** The filters without search term and sort order. */
export const FILTER_KEYS = [
  "kind",
  "type",
  "status",
  "tag",
  "creator",
  "from",
  "to",
  "openComments",
  "inGame",
  "archived",
  "trash",
  "deletionSuggested",
  "withRejected",
] as const;

/** Clear all filters. */
export const NO_FILTERS: SearchPatch = Object.fromEntries(
  FILTER_KEYS.map((key) => [key, undefined]),
);

const oneOf = <T extends string>(list: readonly T[], value: unknown) =>
  list.find((item) => item === value);

/** Text from the URL; the router reads `?q=2024` as a number, so numbers are accepted too. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/** A calendar day `YYYY-MM-DD`; the server does not know `2026-02-31` (422), so it is dropped here. */
function day(value: unknown) {
  const match = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  const [year = 0, month = 0, date = 0] = match.slice(1).map(Number);
  // `setUTCFullYear` instead of `Date.UTC`: years below 100 stay as they are.
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, date);
  const valid =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === date;
  return valid ? match[0] : undefined;
}

/**
 * May a date from the date field be applied right away? Empty (field cleared) or with a four-digit year from 1000. While
 * typing the year, "0002", "0020" and "0202" are already valid dates that do not deserve a search; they wait until the
 * field loses focus.
 */
export const isPlausibleDay = (value: string) => value === "" || /^[1-9]\d{3}-/.test(value);

/**
 * Sorting by relevance exists only with a search term; without one the server rejects it with 422. A set has no status
 * (ADR 0006): with `kind` it is dropped, the filter is hidden there and must not keep working invisibly. `match` only
 * applies with a search term, and only `all` deviates from the default.
 */
const normalize = (search: AssetSearch): AssetSearch => ({
  ...search,
  sort: search.sort === "relevance" && !search.q ? undefined : search.sort,
  status: search.kind === "candidate_set" ? undefined : search.status,
  inGame: search.kind === "candidate_set" ? undefined : search.inGame,
  match: search.q && search.match === "all" ? "all" : undefined,
});

/**
 * State from the URL; unknown and invalid values are dropped instead of breaking the page. Every key is present in the
 * result, even as `undefined`: the router merges the URL with the result, and only this way does `undefined` overwrite an
 * invalid raw value.
 */
export function parseAssetSearch(raw: Record<string, unknown>): AssetSearch {
  return normalize({
    q: text(raw.q),
    project: text(raw.project),
    // `any` (old links, the API) is the library's default and is not kept in the URL.
    kind: oneOf(ASSET_KINDS, raw.kind),
    type: oneOf(ASSET_TYPES, raw.type),
    status: oneOf(VERSION_STATUSES, raw.status),
    tag: text(raw.tag),
    creator: text(raw.creator),
    from: day(raw.from),
    to: day(raw.to),
    sort: oneOf(SEARCH_SORTS, raw.sort),
    match: oneOf(SEARCH_MATCHES, raw.match),
    openComments: raw.openComments === true ? true : undefined,
    inGame: oneOf(USAGE_STATES, raw.inGame),
    archived: raw.archived === true ? true : undefined,
    trash: raw.trash === true ? true : undefined,
    deletionSuggested: raw.deletionSuggested === true ? true : undefined,
    withRejected: raw.withRejected === true ? true : undefined,
    view: raw.view === "list" ? "list" : undefined,
  });
}

/** The new state after a change; invalid and empty values remove the value. */
export function changeAssetSearch(current: AssetSearch, patch: SearchPatch): AssetSearch {
  return parseAssetSearch({ ...current, ...patch });
}

/** The effective sort order: "Approved first" with a search term (on-demand search), otherwise "Newest". */
export function sortOf(search: AssetSearch): SearchSort {
  return normalize(search).sort ?? (search.q ? "relevance" : "created");
}

/** How the search words combine: with a search term one is enough (default), `all` requires all; without a search term there is nothing to combine. */
export const matchOf = (search: AssetSearch): SearchMatch =>
  search.q ? (search.match ?? "any") : "all";

/** Longest search term the server accepts. */
export const SEARCH_Q_MAX = 500;

/** Input the server would reject with 422: the view shows a hint for it instead of an error card. */
export type SearchIssue = "qTooLong" | "tagInvalid";

/** What is wrong with the search term and tag, or `undefined`; then the query may go out. */
export function searchIssue(search: AssetSearch): SearchIssue | undefined {
  if (search.q && search.q.length > SEARCH_Q_MAX) return "qTooLong";
  if (search.tag) {
    try {
      normalizeTag(search.tag);
    } catch {
      return "tagInvalid";
    }
  }
  return undefined;
}

/** Number of filters set (without search term and sort order). */
export const activeFilters = (search: AssetSearch) =>
  FILTER_KEYS.filter((key) => search[key] !== undefined).length;

/**
 * Query parameters for `GET /search` (without `cursor` and `limit`); sets have no status, so it is not sent. The library
 * asks for assets and sets in one list (`kind=any`), the project page (`project`) for assets only. Display mode and
 * rejected assets are not sent: they are a matter of the UI.
 */
export function searchParams(search: AssetSearch, project?: string) {
  return {
    q: search.q,
    match: search.q ? matchOf(search) : undefined,
    project: project ?? search.project,
    kind: search.kind ?? (project ? undefined : ("any" as const)),
    type: search.type,
    status: search.kind === "candidate_set" ? undefined : search.status,
    tag: search.tag,
    creator: search.creator,
    from: search.from,
    to: search.to,
    sort: sortOf(search),
    openComments: search.openComments ? ("true" as const) : undefined,
    inGame: search.kind === "candidate_set" ? undefined : search.inGame,
    archive: search.trash ? ("trash" as const) : search.archived ? ("all" as const) : undefined,
    deletionSuggested: search.deletionSuggested ? ("true" as const) : undefined,
  };
}

/** The filters `kiste search` does not know: they only apply in the UI. */
const CLI_GAPS = [
  "creator",
  "from",
  "to",
  "openComments",
  "archived",
  "trash",
  "deletionSuggested",
] as const;
export type CliGap = (typeof CLI_GAPS)[number];

/**
 * A word for the shell: simple words in double quotes, as one would type them; everything else in single quotes, inside
 * which the shell evaluates nothing (`$(…)`, backticks, `!`). The text may come from someone else's link.
 */
const shellWord = (text: string) =>
  /^[\p{L}\p{N} _.,:;/@+=#-]*$/u.test(text) ? `"${text}"` : `'${text.replaceAll("'", "'\\''")}'`;

/** Slugs, handles and tags stand without quotes as long as nothing in them means something to the shell. */
const optionValue = (text: string) => (/^[\w./@:+=-]+$/.test(text) ? text : shellWord(text));

/**
 * The equivalent CLI command (`kiste search …`) for the search, as the agent view shows it, and the filters the CLI does
 * not know (`unsupported`; they are missing from the command). It asks the same as `searchParams`: `--any` is
 * `match=any`, the sort order appears only when it differs from the server's (relevance with a search term, otherwise
 * newest), the kind only when it differs from assets.
 */
export function agentCommand(search: AssetSearch, project?: string) {
  const params = searchParams(search, project);
  const words = ["kiste", "search"];
  if (params.q) words.push(shellWord(params.q));
  if (params.project) words.push("--project", optionValue(params.project));
  if (params.type) words.push("--type", params.type);
  if (params.status) words.push("--status", params.status);
  if (params.tag) words.push("--tag", optionValue(params.tag));
  if (params.inGame) words.push("--in-game", params.inGame);
  if (params.match === "any") words.push("--any");
  if (params.sort !== (params.q ? "relevance" : "created")) words.push("--sort", params.sort);
  if (params.kind && params.kind !== "asset") words.push("--kind", params.kind);
  return { command: words.join(" "), unsupported: CLI_GAPS.filter((key) => search[key]) };
}
