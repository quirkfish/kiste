// The start page (ADR 0029, section 2): project wall, "Questions for you" and "With agents". What can be tested without
// React lives here; the rendering lives in `components/start/`.
import type { Project } from "@quirkfish/kiste-api";
import type { InboxEntry } from "@/lib/inbox";
import { inventoryTotal, type StateCounts } from "@/lib/inventory";

/** What the old inbox URLs knew (`?side=`, `?project=`, `?type=`, `?entry=`). */
const LEGACY_KEYS = ["side", "project", "type", "entry"] as const;

/** Text from the URL; the router reads `?entry=2024/x` as text, a lone number also as a number. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/**
 * Where an old inbox URL leads (ADR 0029, section 1): `?entry=<project>/<asset>` to that asset's page (a set's asset page
 * redirects to the set's page), any other URL with an inbox key to the start page without it. `undefined`: the URL stays
 * as it is.
 */
export function legacyStartTarget(
  search: Record<string, unknown>,
):
  | { to: "/p/$project/a/$asset"; params: { project: string; asset: string } }
  | { to: "/" }
  | undefined {
  const [project, asset, ...rest] = text(search.entry)?.split("/") ?? [];
  if (project && asset && rest.length === 0) {
    return { to: "/p/$project/a/$asset", params: { project, asset } };
  }
  return LEGACY_KEYS.some((key) => key in search) ? { to: "/" } : undefined;
}

/** Reasons that live in an asset's comments (a resolved thread, a mention, an open thread). */
const COMMENT_REASONS: ReadonlySet<InboxEntry["reasons"][number]> = new Set([
  "fix_reported",
  "mentioned",
  "open_thread",
]);

/**
 * The asset page URL for an entry (ADR 0029, section 6): if it is waiting because of a comment, it opens the "Comments"
 * tab, otherwise "Details" (unspecified).
 */
export const entrySearch = (entry: Pick<InboxEntry, "reasons">): { tab?: "comments" } =>
  entry.reasons.some((reason) => COMMENT_REASONS.has(reason)) ? { tab: "comments" } : {};

/** A tile of the project wall: the project with its counts and the number of new assets (`useProjectNew`). */
export type WallProject = {
  project: Project;
  counts: StateCounts;
  synced: boolean;
  /** New assets, as "Start pass · n" names them (a held "All seen" already counts). */
  fresh: number;
};

/** The wall: projects with assets, most new ones first, then the largest, then by name. */
export function wallOrder(items: readonly WallProject[]): WallProject[] {
  return items
    .filter((item) => inventoryTotal(item.counts) > 0)
    .sort(
      (a, b) =>
        b.fresh - a.fresh ||
        inventoryTotal(b.counts) - inventoryTotal(a.counts) ||
        a.project.name.localeCompare(b.project.name),
    );
}

/** A list's entries by project, in the order the projects first occur (most recent change). */
export function groupByProject(entries: readonly InboxEntry[]) {
  const groups = new Map<
    string,
    { projectId: string; projectSlug: string; entries: InboxEntry[] }
  >();
  for (const entry of entries) {
    const group = groups.get(entry.projectId);
    if (group) group.entries.push(entry);
    else
      groups.set(entry.projectId, {
        projectId: entry.projectId,
        projectSlug: entry.projectSlug,
        entries: [entry],
      });
  }
  return [...groups.values()];
}
