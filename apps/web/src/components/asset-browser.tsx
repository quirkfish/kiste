import type { SearchHit } from "@quirkfish/kiste-api";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetSearchQuery, projectsQuery } from "@/api";
import { AssetCard, CARD_GRID, type HitPick } from "@/components/asset-card";
import { AssetFilters } from "@/components/asset-filters";
import { AgentView } from "@/components/library/agent-view";
import { GROUPS, GroupHeading } from "@/components/library/group-heading";
import { HitTable } from "@/components/library/hit-table";
import { NeedBrief } from "@/components/library/need-brief";
import { QuickLook } from "@/components/library/quick-look";
import { RecentAssets } from "@/components/library/recent-assets";
import { SelectionBar } from "@/components/library/selection-bar";
import { SetHitCard } from "@/components/sets/set-hit-card";
import { useShortcuts } from "@/components/shortcuts";
import { PlayAllProvider } from "@/components/sprite/sprite-canvas";
import { PlayAllToggle } from "@/components/sprite/sprite-thumb";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  type AssetSearch,
  activeFilters,
  changeAssetSearch,
  NO_FILTERS,
  type SearchPatch,
  searchIssue,
  sortOf,
} from "@/lib/asset-search";
import { hardError } from "@/lib/errors";
import { useLoadMore, useToday } from "@/lib/hooks";
import { useNoProjects } from "@/lib/projects";
import { hitSheet } from "@/lib/sprite-sheet";
import { groupByTime, isTimeSort, timeKindOf } from "@/lib/time-groups";
import { cn } from "@/lib/utils";

/**
 * The library (ADR 0012): search field and facets, hits as a table or grid with infinite scrolling, preview (Quick
 * Look), selection bar, agent view and the "Nothing suitable?" brief. It shows all assets and candidate sets in one list
 * (with `project` in the URL only those of one project). The `search` state belongs to the URL; `onSearchChange` gets
 * the new one. Sorted by a time, the hits stand in groups by part of the day and calendar day (`groupByTime`); a group is
 * only a heading in between, cursor and selection run over all hits as one list. Selection, cursor and preview are transient and belong to the view.
 *
 * Keyboard (via `useShortcuts`): `j`/`k` move between hits, space opens the preview, `x` selects, Enter opens, Esc
 * closes the preview; in the search field ↓ moves to the hits. The cursor is the highlighted hit; focusing an element in
 * a row makes it the cursor, and `j`/`k` move focus along when it is already in the list.
 */
export function AssetBrowser({
  search,
  onSearchChange,
  searchFieldId,
}: {
  search: AssetSearch;
  onSearchChange: (search: AssetSearch) => void;
  /** `id` of the search field so ⌘K finds it (see `SEARCH_FIELD_ID`); only the library sets it. */
  searchFieldId?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // What the server rejected with 422 (search term too long, invalid tag) is shown as a hint, without asking.
  const issue = searchIssue(search);
  // While a changed search loads, the previous hits stay (marked busy) instead of a skeleton: rows, set rows included,
  // do not flash away and back on every keystroke or filter.
  const results = useInfiniteQuery({
    ...assetSearchQuery(search),
    enabled: !issue,
    placeholderData: keepPreviousData,
  });
  // For the project name on a hit; the sidebar has already loaded the projects.
  const projects = useQuery(projectsQuery);
  const change = (patch: SearchPatch) => onSearchChange(changeAssetSearch(search, patch));

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = results;
  const sentinel = useLoadMore(
    () => void fetchNextPage(),
    hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
  );

  const pages = results.data?.pages;
  const hits = useMemo(() => pages?.flatMap((page) => page.items) ?? [], [pages]);
  // Discarded assets come last with "Approved first" but stay in the list; the library hides them unless asked for
  // (the "Discarded" status filter asks for them too).
  const hideRejected = !search.withRejected && search.status !== "rejected";
  const visible = useMemo(
    () => (hideRejected ? hits.filter((hit) => hit.status !== "rejected") : hits),
    [hits, hideRejected],
  );
  // The order of the hits on screen: after a change of the sort order the previous hits stay until the new ones arrive,
  // and grouped by another time they would fall to pieces.
  const sort = pages?.[0]?.sort ?? sortOf(search);
  const timeKind = timeKindOf(sort);
  const today = useToday();
  const headings = useId();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `today` stands for the clock `groupByTime` reads.
  const groups = useMemo(
    () => (isTimeSort(sort) ? groupByTime(visible, sort, { more: hasNextPage }) : undefined),
    [visible, sort, hasNextPage, today],
  );
  const hidden = hits.length - visible.length;
  const approved = visible.filter((hit) => hit.status === "approved").length;
  const narrowed = Boolean(search.q) || activeFilters(search) > 0;
  // A person's whole library without a project is empty, with or without filters: the empty state says so.
  const noAccess = useNoProjects();
  const grid = search.view !== "list";
  const projectOf = (hit: SearchHit) => projects.data?.find((p) => p.slug === hit.projectSlug);
  const projectNameOf = (hit: SearchHit) => projectOf(hit)?.name ?? hit.projectSlug;
  // The crate before the project name (ADR 0029); `null` is neutral.
  const projectColorOf = (hit: SearchHit) => projectOf(hit)?.color ?? null;

  // Cursor, selection and preview. Without a choice the cursor is the first hit, so space works right away.
  const [cursorId, setCursorId] = useState<string>();
  const cursor = visible.find((hit) => hit.id === cursorId) ?? visible[0];
  // The selection holds the hits themselves: it survives new searches, and the references stay valid.
  const [selected, setSelected] = useState<ReadonlyMap<string, SearchHit>>(new Map());
  const [selectionTouched, setSelectionTouched] = useState(false);
  const [preview, setPreview] = useState<{ focus: boolean }>();
  const opener = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState("");
  // "Play all" on sprite cards: start time of the shared clock, otherwise `null`.
  const [playAll, setPlayAll] = useState<number | null>(null);
  const selection = [...selected.values()];

  const toggle = useCallback((hit: SearchHit) => {
    setSelectionTouched(true);
    setSelected((old) => {
      const next = new Map(old);
      if (!next.delete(hit.id)) next.set(hit.id, hit);
      return next;
    });
  }, []);
  const clearSelection = () => {
    setSelectionTouched(true);
    setSelected(new Map());
  };
  const setCursor = useCallback((id: string) => setCursorId(id), []);
  const openPreview = useCallback((id: string, element: HTMLElement) => {
    setCursorId(id);
    opener.current = element;
    setPreview({ focus: true });
  }, []);
  function closePreview(restoreFocus: boolean) {
    setPreview(undefined);
    if (restoreFocus && opener.current?.isConnected) opener.current.focus();
  }

  /** Moves the cursor to `hit`; focus follows if it is already in the list, otherwise the row scrolls into view. */
  function moveTo(hit: SearchHit, position: number) {
    setCursorId(hit.id);
    setMoved(t("library.moved", { name: hit.name, position, total: visible.length }));
    const row = list.current?.querySelector<HTMLElement>(`[data-hit-id="${CSS.escape(hit.id)}"]`);
    if (list.current?.contains(document.activeElement)) {
      // Focus alone would leave the row half under the group heading: scrolling is left to the row.
      row?.querySelector<HTMLElement>("a[data-hit-name]")?.focus({ preventScroll: true });
    }
    row?.scrollIntoView?.({ block: "nearest" });
  }
  function step(direction: 1 | -1) {
    if (!cursor) return;
    const index = visible.indexOf(cursor) + direction;
    const next = visible[index];
    if (next) moveTo(next, index + 1);
    else if (direction === 1 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }
  function open(hit: SearchHit) {
    // Enter on a checkbox or a selection belongs to them.
    const { activeElement } = document;
    if (activeElement instanceof HTMLInputElement || activeElement instanceof HTMLSelectElement) {
      return;
    }
    const { projectSlug, slug } = hit;
    void (hit.kind === "candidate_set"
      ? navigate({ to: "/p/$project/sets/$set", params: { project: projectSlug, set: slug } })
      : navigate({ to: "/p/$project/a/$asset", params: { project: projectSlug, asset: slug } }));
  }

  useShortcuts(
    visible.length === 0 || !cursor
      ? []
      : [
          { key: "j", description: "library.shortcuts.next", handler: () => step(1) },
          { key: "k", description: "library.shortcuts.previous", handler: () => step(-1) },
          {
            key: " ",
            description: "library.shortcuts.preview",
            handler: () => (preview ? closePreview(false) : setPreview({ focus: false })),
          },
          { key: "x", description: "library.shortcuts.select", handler: () => toggle(cursor) },
          { key: "Enter", description: "library.shortcuts.open", handler: () => open(cursor) },
          ...(preview
            ? [
                {
                  key: "Escape",
                  description: "library.shortcuts.close",
                  // If focus was in the preview, it returns to whatever opened it.
                  handler: () =>
                    closePreview(
                      Boolean(document.activeElement?.closest("[aria-label][data-quick-look]")),
                    ),
                },
              ]
            : []),
        ],
  );

  const pick = (hit: SearchHit): HitPick => ({
    selected: selected.has(hit.id),
    current: hit.id === cursor?.id,
    onToggle: toggle,
    onCurrent: setCursor,
  });
  const card = (hit: SearchHit) => {
    const Card = hit.kind === "candidate_set" ? SetHitCard : AssetCard;
    return (
      <Card
        key={hit.id}
        hit={hit}
        projectName={projectNameOf(hit)}
        projectColor={projectColorOf(hit)}
        timeKind={timeKind}
        grouped={groups !== undefined}
        {...pick(hit)}
      />
    );
  };
  const selectedIds = new Set(selected.keys());
  const selectionText = selection.length
    ? t("library.selection.announce", {
        count: selection.length,
        names: selection.map((hit) => hit.name).join(", "),
      })
    : selectionTouched
      ? t("library.selection.announceNone")
      : "";

  return (
    <div
      className={cn("grid items-start gap-6", preview && "lg:grid-cols-[minmax(0,1fr)_22.5rem]")}
    >
      <div className="min-w-0">
        <AssetFilters
          search={search}
          onChange={change}
          searchFieldId={searchFieldId}
          onArrowDown={() => list.current?.querySelector<HTMLElement>("[data-hit-name]")?.focus()}
        />
        {!issue && (
          <div className="mb-4">
            <AgentView search={search} />
          </div>
        )}
        {!search.q && <RecentAssets project={search.project} />}
        {/* Selection and cursor are announced: the selection bar is not always there, the announcement is. */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {selectionText}
        </p>
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {moved}
        </p>
        <div ref={list} aria-busy={results.isPlaceholderData || undefined} className={GROUPS}>
          {issue ? (
            <EmptyState title={t("assets.invalid.title")} hint={t(`assets.invalid.${issue}`)} />
          ) : results.isPending ? (
            <LoadingState rows={6} className={grid ? CARD_GRID : undefined} />
          ) : hardError(results) ? (
            <ErrorState error={results.error} onRetry={() => results.refetch()} />
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                <p aria-live="polite" className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-semibold">
                    {t(hasNextPage ? "library.resultsMore" : "library.results", {
                      count: visible.length,
                    })}
                  </span>
                  {approved > 0 && (
                    <span className="text-muted-foreground">
                      {t("library.approvedCount", { count: approved })}
                    </span>
                  )}
                  {hidden > 0 && (
                    <span className="text-muted-foreground">
                      {t("library.hiddenRejected", { count: hidden })}
                    </span>
                  )}
                </p>
                {hidden > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={t("library.showRejectedLabel")}
                    onClick={() => change({ withRejected: true })}
                  >
                    {t("library.showRejected")}
                  </Button>
                )}
              </div>
              {visible.length === 0 && noAccess ? (
                <EmptyState title={t("assets.noAccess.title")} hint={t("assets.noAccess.hint")} />
              ) : visible.length === 0 ? (
                <EmptyState
                  title={t(narrowed ? "assets.noMatch" : "assets.empty")}
                  hint={t(narrowed ? "assets.noMatchHint" : "assets.emptyHintSearch")}
                >
                  {narrowed && (
                    <Button
                      variant="outline"
                      onClick={() => change({ q: undefined, ...NO_FILTERS })}
                    >
                      {t("assets.filters.resetAll")}
                    </Button>
                  )}
                </EmptyState>
              ) : grid ? (
                <PlayAllProvider value={playAll}>
                  {visible.some((hit) => hitSheet(hit)) && (
                    <div className="mb-3">
                      <PlayAllToggle epoch={playAll} onChange={setPlayAll} />
                    </div>
                  )}
                  {groups ? (
                    <div className="grid gap-4">
                      {groups.map((group) => {
                        const id = `${headings}-${group.key}`;
                        return (
                          <section key={group.key}>
                            {/* Wider than the tiles by the ring of the cursor, so it covers that too; `mb-1` leaves the ring of the first row free. */}
                            <GroupHeading
                              group={group}
                              id={id}
                              className="-mx-1 mb-1 bg-muted px-1 pt-2 pb-1"
                            />
                            <ul aria-labelledby={id} className={CARD_GRID}>
                              {group.hits.map(card)}
                            </ul>
                          </section>
                        );
                      })}
                    </div>
                  ) : (
                    <ul className={CARD_GRID}>{visible.map(card)}</ul>
                  )}
                </PlayAllProvider>
              ) : (
                <HitTable
                  hits={visible}
                  groups={groups}
                  timeKind={timeKind}
                  projectName={projectNameOf}
                  projectColor={projectColorOf}
                  cursor={cursor?.id}
                  selected={selectedIds}
                  onCurrent={setCursor}
                  onToggle={toggle}
                  onPreview={openPreview}
                />
              )}
              {hasNextPage && !isFetchNextPageError && (
                // Sits 24 rem above its position, so loading more starts before the end of the list.
                <div ref={sentinel} aria-hidden className="relative -top-96 h-px" />
              )}
              {isFetchingNextPage && <LoadingState rows={1} className="mt-3" />}
              {isFetchNextPageError && results.error && (
                <div className="mt-3">
                  <ErrorState error={results.error} onRetry={() => void fetchNextPage()} />
                </div>
              )}
            </>
          )}
        </div>
        {search.q && !issue && !results.isPending && (
          <NeedBrief search={search} refs={selection.map((hit) => hit.ref)} />
        )}
        {selection.length > 0 && <SelectionBar selection={selection} onClear={clearSelection} />}
      </div>
      {preview && cursor && (
        <QuickLook hit={cursor} focusOnOpen={preview.focus} onClose={closePreview} />
      )}
    </div>
  );
}
