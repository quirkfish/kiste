// The sidebar (ADR 0029, section 1): start, library and the projects. The rendering lives in `components/sidebar.tsx`;
// what can be tested without React lives here.
import type { Project } from "@quirkfish/kiste-api";
import { parseAssetSearch } from "@/lib/asset-search";
import { inventoryTotal, type StateCounts } from "@/lib/inventory";

/** The library: all assets, with `?project=` only those of one project. */
export const LIBRARY = "/library";

/** `id` of the library's search field; ⌘K focuses it. */
export const SEARCH_FIELD_ID = "library-search";

/** The search shortcut as the platform writes it (sidebar and the library's search field). */
export const SEARCH_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

/**
 * Which sidebar project belongs to the current view: on its pages and in the library with `?project=`. In the library
 * without a project `{}` (there "Library" is the current entry, also with a search term or filters), elsewhere
 * `undefined`.
 */
export function navScope(
  pathname: string,
  search: Record<string, unknown>,
): { project?: string } | undefined {
  const inProject = /^\/p\/([^/]+)/.exec(pathname)?.[1];
  if (inProject) return { project: inProject };
  if (pathname !== LIBRARY) return undefined;
  const { project } = parseAssetSearch(search);
  return project ? { project } : {};
}

/**
 * The sidebar's projects: the active ones with assets, by name, plus the current one (`current`, slug) even if it is
 * empty, so you can see where you are. `empty` counts the other empty ones for the "n empty projects" row; empty means
 * all zeros in `counts` (a waiting set without a target counts). While the counts are missing (`counts` undefined,
 * loading or failed), all active ones are listed and `empty` is 0: better one row too many than a vanished project.
 */
export function sidebarProjects(
  projects: readonly Project[],
  counts: readonly { projectId: string; counts: StateCounts }[] | undefined,
  current?: string,
): { listed: Project[]; empty: number } {
  const filled =
    counts &&
    new Set(counts.filter((item) => inventoryTotal(item.counts) > 0).map((item) => item.projectId));
  // A project without an entry in `counts` is empty, as on the start page.
  const hidden = (project: Project) =>
    filled !== undefined && !filled.has(project.id) && project.slug !== current;
  const active = projects.filter((project) => !project.archivedAt);
  return {
    listed: active.filter((p) => !hidden(p)).sort((a, b) => a.name.localeCompare(b.name)),
    empty: active.filter(hidden).length,
  };
}

/**
 * Focuses the library's search field and selects the text so the next keystroke replaces it. After a page change the
 * field only exists once the page has rendered; so it retries for a few frames, also because only the library's field
 * carries this `id` (the project page's would be gone again right away).
 */
export function focusSearchField(tries = 60) {
  const field = document.getElementById(SEARCH_FIELD_ID);
  if (field instanceof HTMLInputElement) {
    field.focus();
    field.select();
  } else if (tries > 0) {
    requestAnimationFrame(() => focusSearchField(tries - 1));
  }
}
