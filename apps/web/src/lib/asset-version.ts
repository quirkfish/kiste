// State of the asset page in the URL: the version shown (`?v=3`), so links to a specific version can be shared and the
// back button returns to the previous version; the open tab (`?tab=versions`) and a thread the page jumps to
// (`?thread=<id>`, opens "Comments").

/** The tabs to the right of the stage (ADR 0029); the first is the default. */
export const ASSET_TABS = ["details", "versions", "comments"] as const;
export type AssetTab = (typeof ASSET_TABS)[number];

export type VersionSearch = {
  /** Version number; without it the page shows the current version. */
  v?: number;
  /** The open tab; without it "Details" (unless `thread` is set). */
  tab?: AssetTab;
  /** A comment thread (ID of the root comment): the page opens "Comments" and jumps to it. */
  thread?: string;
};

/**
 * A version number from the URL; `undefined` for anything that is not an integer from 1. The router reads `?v=3` as a
 * number and `?v=03` as text; notations such as `0x10` or `1e1` do not count.
 */
export function parseVersionNumber(raw: unknown): number | undefined {
  const n =
    typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : 0;
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

/** The tab from the URL; "Details" is the default and not kept in the URL, unknown values are dropped. */
function parseTab(raw: unknown): AssetTab | undefined {
  return ASSET_TABS.find((tab) => tab !== "details" && tab === raw);
}

/** Comment IDs are short strings of letters, digits, `-` and `_`; anything else is dropped. */
function parseThread(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[\w-]{1,64}$/.test(raw) ? raw : undefined;
}

/**
 * State from the URL; unknown and invalid values are dropped instead of breaking the page. Every key is present in the
 * result, even as `undefined`: the router merges the URL with the result, and only this way does `undefined` overwrite an
 * invalid raw value (see `parseAssetSearch`).
 */
export function parseVersionSearch(raw: Record<string, unknown>): VersionSearch {
  return { v: parseVersionNumber(raw.v), tab: parseTab(raw.tab), thread: parseThread(raw.thread) };
}

/**
 * The tab the page shows: "Comments" for a thread (it wins against another tab too, otherwise the thread would be
 * hidden), otherwise the one from the URL, otherwise "Details".
 */
export const shownTab = ({ tab, thread }: Pick<VersionSearch, "tab" | "thread">): AssetTab =>
  thread ? "comments" : (tab ?? "details");

/**
 * The URL after switching versions on the same page (version bar, `j`/`k`): the tab shown stays and is then set
 * explicitly, because the jump to a thread belonged to the previous version and is dropped.
 */
export const versionSearch = (prev: VersionSearch, v: number): VersionSearch => {
  const tab = shownTab(prev);
  return { ...prev, v, tab: tab === "details" ? undefined : tab, thread: undefined };
};
