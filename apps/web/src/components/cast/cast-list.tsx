import type { AssetType, CastState } from "@kiste/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { LayoutGridIcon, ListIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { castCountsQuery, castQuery } from "@/api";
import { CastCard } from "@/components/cast/cast-card";
import { CastCleanup } from "@/components/cast/cast-cleanup";
import { CastDetails } from "@/components/cast/cast-details";
import {
  CastSwitches,
  ProjectSearch,
  SyncedNote,
  TypeSwitch,
  UnsyncedHint,
} from "@/components/cast/cast-head";
import { CastRow, castDetailsId, stateLabelKey } from "@/components/cast/cast-row";
import { RowActions } from "@/components/cast/row-actions";
import { StartPassLink } from "@/components/cast/start-pass-link";
import { useProjectNew } from "@/components/cast/use-new";
import { VerdictActions } from "@/components/cast/verdict-actions";
import { judgedAssetIds, useVerdicts, verdictPlace } from "@/components/cast/verdicts";
import { holdAction, useHeldActions } from "@/components/sets/held";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useCan } from "@/lib/can";
import {
  type CastCounts,
  type CastEntry,
  type CastSearch,
  type CastView,
  castGroups,
  defaultCastState,
  groupsByDir,
  shownStates,
} from "@/lib/cast";
import { type CastLayout, useCastLayout } from "@/lib/cast-layout";
import { hardError } from "@/lib/errors";
import { seenProjectSlugs } from "@/lib/held-actions";
import { useLoadMore } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * "Mark all as seen" (ADR 0025, section 2): sets the mark of the whole project to `asOf` of the loaded list, even when
 * filtered by type; the button therefore names the number of all new assets in the project (`GET /cast/counts`). The
 * server cannot undo the mark, so like verdicts the call goes out only after 5 s, with "Undo". While it waits, the
 * page shows nothing as new anymore (what was new is shown in its in-game state), and the button is gone.
 */
export function MarkSeen({
  project,
  name,
  asOf,
  pin,
  count,
  label = "cast.markSeen",
}: {
  project: string;
  name: string;
  asOf: string;
  /** Pins the shown state in the URL and returns the new URL ("Undo" leads there). */
  pin: () => string;
  /**
   * The number shown; without it, the project's new assets (sidebar). At the end of the pass, the entries of its
   * snapshot without a verdict: exactly those are marked by `until = asOf` (ADR 0025, addendum).
   */
  count?: number;
  /** The button text (with `count`); at the end of the pass "Mark the rest as seen". */
  label?: string;
}) {
  const { t } = useTranslation();
  const projectNew = useProjectNew().byProject(project)?.new;
  // Once the mark is pending, there is nothing left to mark (`useProjectNew` then counts 0).
  const seenHeld = seenProjectSlugs(useHeldActions()).has(project);
  const news = seenHeld ? 0 : (count ?? projectNew);
  if (!news) return null;
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() =>
        holdAction({
          kind: "seen",
          target: { kind: "project", slug: project, name },
          body: { until: asOf },
          from: pin(),
        })
      }
    >
      {t(label, { count: news })}
    </Button>
  );
}

/**
 * The groups of a state: heading (folder in game or type) with count and below it rows (`layout` `list`) or cards
 * (`grid`), each with its one action (`RowActions`). Verdicts (ADR 0025, section 3) are on the row or in the expanded
 * part (`verdictPlace`), "Take" on the candidates. Verdicts from editor, commenting from commenter.
 * `pin` pins the shown state in the URL before a verdict and returns it ("Undo" leads there); without `pin` the current
 * URL applies. Cards carry their position in the list, starting at `offset + 1`.
 */
function CastGroups({
  entries,
  state,
  heading: Heading,
  project,
  synced,
  open,
  onToggle,
  pin,
  layout,
  offset = 0,
}: {
  entries: CastEntry[];
  state: CastState;
  heading: "h2" | "h3";
  project: string;
  synced: boolean;
  open: string | undefined;
  onToggle: (slug: string) => void;
  pin?: () => string;
  layout: CastLayout;
  offset?: number;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(project, "write");
  const mayComment = useCan(project, "comment");
  const verdicts = useVerdicts(pin);
  const label = (key: string) =>
    groupsByDir(state) ? key || t("cast.group.root") : t(`assets.type.${key}`);
  const groups = castGroups(entries, state, label);
  const starts = groups.map((_, index) =>
    groups.slice(0, index).reduce((sum, group) => sum + group.entries.length, offset),
  );
  return groups.map((group, index) => (
    <section key={group.key} data-cast-group={group.key} className="mt-4 first:mt-0">
      <Heading
        className={cn(
          "flex items-baseline gap-2 px-0.5 pb-2 font-semibold text-muted-foreground text-[13px]",
          groupsByDir(state) && group.key && "font-mono",
        )}
      >
        {label(group.key)}
        <span className="font-normal text-xs tabular-nums">{group.entries.length}</span>
      </Heading>
      <ul
        className={cn(
          "grid",
          layout === "list"
            ? "gap-2.5"
            : "grid-cols-2 gap-2.5 lg:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] lg:gap-3.5",
        )}
      >
        {group.entries.map((entry, at) => {
          const place = verdictPlace(entry);
          const isOpen = open === entry.slug;
          const actions = (
            <RowActions
              entry={entry}
              project={project}
              place={place}
              verdicts={verdicts}
              onCommented={pin}
              open={isOpen}
              onToggle={() => onToggle(entry.slug)}
              compact={layout === "grid"}
            />
          );
          const details =
            place === "details" ? (
              <VerdictActions
                entry={entry}
                project={project}
                mayWrite={mayWrite}
                mayComment={mayComment}
                verdicts={verdicts}
                onCommented={pin}
              />
            ) : undefined;
          const onTake = mayWrite ? (number: number) => verdicts.take(entry, number) : undefined;
          if (layout === "list") {
            return (
              <CastRow
                key={entry.assetId}
                entry={entry}
                project={project}
                synced={synced}
                open={isOpen}
                actions={actions}
                detailActions={details}
                onTake={onTake}
              />
            );
          }
          // In the grid the expanded part sits below the card, across the full width.
          return (
            <Fragment key={entry.assetId}>
              <CastCard
                entry={entry}
                number={(starts[index] ?? 0) + at + 1}
                synced={synced}
                project={project}
                open={isOpen}
                actions={actions}
              />
              {isOpen && (
                <li className="col-span-full grid">
                  <CastDetails
                    entry={entry}
                    id={castDetailsId(entry)}
                    verdicts={details}
                    onTake={onTake}
                  />
                </li>
              )}
            </Fragment>
          );
        })}
      </ul>
    </section>
  ));
}

/** List or grid, as a toggle in the list header (radio group). */
function LayoutSwitch({
  layout,
  onChange,
}: {
  layout: CastLayout;
  onChange: (layout: CastLayout) => void;
}) {
  const { t } = useTranslation();
  return (
    <SegmentedControl
      label={t("cast.layout.label")}
      value={layout}
      onChange={onChange}
      className="relative"
      options={[
        {
          value: "list",
          title: t("cast.layout.list"),
          label: (
            <>
              <ListIcon aria-hidden />
              <span className="sr-only">{t("cast.layout.list")}</span>
            </>
          ),
        },
        {
          value: "grid",
          title: t("cast.layout.grid"),
          label: (
            <>
              <LayoutGridIcon aria-hidden />
              <span className="sr-only">{t("cast.layout.grid")}</span>
            </>
          ),
        },
      ]}
    />
  );
}

/**
 * "Start pass · n" below the list in the "New" state (ADR 0029, section 6): sticks to the bottom edge of the scrolling
 * `main` (the negative margin compensates for its padding `p-4`/`lg:p-6` and the bottom safe area).
 */
function PassDock({
  project,
  type,
  count,
}: {
  project: string;
  type: CastSearch["type"];
  count: number;
}) {
  return (
    <div
      data-slot="pass-dock"
      className="pointer-events-none sticky -bottom-[max(1rem,env(safe-area-inset-bottom))] z-10 -mx-4 -mb-[max(1rem,env(safe-area-inset-bottom))] flex justify-center bg-linear-to-b from-transparent to-55% to-muted px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] lg:-bottom-6 lg:-mx-6 lg:-mb-6 lg:pb-6"
    >
      <StartPassLink
        project={project}
        count={count}
        type={type}
        size="lg"
        className="pointer-events-auto"
      />
    </div>
  );
}

/** What "Start pass · n" in the header needs: the number of new assets and the list's type filter, which it carries along. */
export type StartPass = { count: number; type?: AssetType };

/**
 * A project's cast (ADR 0025, section 1; look ADR 0029, section 6): the header (`head`, with "Start pass · n"), the
 * switches with the inventory strip, the game sync (the hint without it), the type toggle, the search field, "… mark as
 * seen" and below it the list with groups, paged endlessly like the library. Without `?state=` the first non-empty state
 * applies; for that the page first asks for the counts (`castCountsQuery`), then the entries. The view state belongs to
 * the URL; `onSearchChange` receives the new one.
 */
export function CastList({
  project,
  projectName = project,
  search,
  onSearchChange,
  head,
}: {
  project: string;
  /** The name for the "Mark all as seen" notice. */
  projectName?: string;
  search: CastSearch;
  onSearchChange: (search: CastSearch) => void;
  /**
   * The header above everything; it gets "Start pass" as soon as there is something new: with a type filter the list's
   * number (it knows the pending verdicts), without one the project's number in advance (`useProjectNew`) until the
   * list is there.
   */
  head?: (pass: StartPass | undefined) => ReactNode;
}) {
  const mayWrite = useCan(project, "write");
  const held = useHeldActions();
  // While "Mark all as seen" is pending or in flight, the page already shows nothing as new (`useProjectNew`).
  const seenHeld = seenProjectSlugs(held).has(project);
  // A verdict that is pending or in flight already takes its asset out of "New": it appears in its in-game state, as
  // with "Mark all as seen", and "Undo" brings it back.
  const judged = judgedAssetIds(held);
  const unNew = (entry: CastEntry): CastEntry =>
    entry.state === "new" && judged.has(entry.assetId)
      ? { ...entry, state: entry.usage.state }
      : entry;
  const router = useRouter();
  const [layout, setLayout] = useCastLayout(search.type);
  // Whether "… mark as seen" has anything to mark (the number of the whole project, `MarkSeen`).
  const projectNew = useProjectNew().byProject(project)?.new ?? 0;
  // The page shows what was new in its in-game state (`usage.state`); for that it needs all new entries.
  const wasNew = useInfiniteQuery({
    ...castQuery(project, { state: "new", type: search.type }),
    enabled: seenHeld,
  });
  const { hasNextPage: moreNew, isFetchingNextPage: loadingNew, fetchNextPage: fetchNew } = wasNew;
  useEffect(() => {
    if (seenHeld && moreNew && !loadingNew) void fetchNew();
  }, [seenHeld, moreNew, loadingNew, fetchNew]);
  const movedNew: CastEntry[] = seenHeld
    ? (wasNew.data?.pages.flatMap((page) => page.items) ?? []).map((entry) => ({
        ...entry,
        state: entry.usage.state,
      }))
    : [];
  // The counts after "Mark all as seen" or after pending verdicts on loaded new entries (`judgedNew`). The counts fetched
  // in advance (for the preselected state) don't know the verdicts: the view stays on "New" until the verdicts have arrived.
  const hideNew = (counts: CastCounts, judgedNew: readonly CastEntry[] = []): CastCounts => {
    if (!seenHeld) {
      const moved = { ...counts };
      for (const entry of judgedNew) {
        moved.new -= 1;
        moved[entry.usage.state] += 1;
      }
      return moved;
    }
    const moved = { ...counts, new: 0 };
    for (const entry of movedNew) moved[entry.state as CastState] += 1;
    return moved;
  };
  // The advance counts are needed without `?state=` (for the first non-empty state) and for an in-game state: without
  // a game sync it has no switch and counts as none.
  const needsProbe =
    search.state === undefined || search.state === "in_game" || search.state === "left_game";
  const probe = useQuery({ ...castCountsQuery(project, search.type), enabled: needsProbe });
  const probed = probe.data && {
    counts: hideNew(probe.data.counts),
    synced: probe.data.syncedAt !== null,
  };
  const view: CastView | undefined = !needsProbe
    ? search.state
    : !probed
      ? undefined
      : search.state !== undefined && shownStates(probed.synced).some((s) => s === search.state)
        ? search.state
        : defaultCastState(probed.counts, probed.synced);
  const state = view === "all" ? undefined : view;
  const results = useInfiniteQuery({
    ...castQuery(project, { state, type: search.type }),
    enabled: view !== undefined,
  });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = results;
  const sentinel = useLoadMore(
    () => void fetchNextPage(),
    hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
  );

  // The counts of the last shown list: while the new one loads after a type or state change, switches, strip and
  // toggle stay (and focus inside them) instead of disappearing with the list.
  const lastShown = useRef<Shown | undefined>(undefined);

  const ready = view !== undefined && results.isSuccess ? results.data : undefined;
  const first = ready?.pages[0];
  const loaded = ready?.pages.flatMap((page) => page.items) ?? [];
  const counts = first
    ? hideNew(
        first.counts,
        loaded.filter((entry) => entry.state === "new" && judged.has(entry.assetId)),
      )
    : undefined;
  const fresh: Shown | undefined =
    first && counts && view !== undefined
      ? { view, counts, synced: first.syncedAt != null, syncedAt: first.syncedAt }
      : undefined;
  useEffect(() => {
    if (fresh) lastShown.current = fresh;
  });
  const shown = fresh ?? lastShown.current;
  // Without `?state=` the view follows the counts and would jump after every reload (e.g. from "New" to "Waiting for
  // you"). "Mark all as seen" and the first verdict therefore pin the shown state in the URL (ADR 0025, addendum);
  // afterwards "Undo" does too.
  const pin = () => {
    const pinned = { ...search, state: view };
    onSearchChange(pinned);
    return router.buildLocation({ to: "/p/$project", params: { project }, search: pinned }).href;
  };
  // Until the list is there, the header names the project's number; with a type filter it waits for the list.
  const pass: StartPass | undefined = counts
    ? counts.new > 0
      ? { count: counts.new, type: search.type }
      : undefined
    : !search.type && projectNew > 0
      ? { count: projectNew }
      : undefined;

  let body: ReactNode;
  if (view === undefined) {
    body = hardError(probe) ? (
      <ErrorState error={probe.error} onRetry={() => probe.refetch()} />
    ) : (
      <LoadingState rows={4} />
    );
  } else if (results.isPending) {
    body = <LoadingState rows={4} />;
  } else if (hardError(results)) {
    body = <ErrorState error={results.error} onRetry={() => results.refetch()} />;
  } else if (first && counts && fresh) {
    const entries = seenHeld
      ? [
          ...loaded.filter((entry) => entry.state !== "new"),
          ...movedNew.filter((entry) => state === undefined || entry.state === state),
        ].sort((a, b) => (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0))
      : loaded.map(unNew).filter((entry) => state === undefined || entry.state === state);
    body = (
      <CastBody
        project={project}
        search={search}
        onSearchChange={onSearchChange}
        view={view}
        entries={entries}
        synced={fresh.synced}
        empty={Object.values(first.counts).every((count) => count === 0)}
        pin={search.state === undefined ? pin : undefined}
        layout={layout}
      />
    );
  }

  return (
    <div className="grid gap-4">
      {head?.(pass)}
      {shown && (
        <div className="mt-2 grid gap-2" aria-busy={!fresh || undefined}>
          <CastSwitches
            project={project}
            search={search}
            active={shown.view}
            counts={shown.counts}
            synced={shown.synced}
          />
          {shown.syncedAt && <SyncedNote syncedAt={shown.syncedAt} />}
        </div>
      )}
      {shown && !shown.synced && <UnsyncedHint project={project} />}
      <div className="flex flex-wrap items-center gap-3">
        <TypeSwitch
          value={search.type}
          onChange={(type) => onSearchChange({ ...search, type, open: undefined })}
        />
        <ProjectSearch project={project} name={projectName} />
        <LayoutSwitch layout={layout} onChange={setLayout} />
        {first && (
          <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
            <MarkSeen project={project} name={projectName} asOf={first.asOf} pin={pin} />
          </div>
        )}
      </div>
      {fresh?.synced &&
        mayWrite &&
        counts &&
        (view === "left_game" || view === "never") &&
        counts[view] > 0 && (
          <CastCleanup project={project} state={view} type={search.type} count={counts[view]} />
        )}
      {body}
      {fresh && hasNextPage && !isFetchNextPageError && (
        // Sits 24 rem higher than it appears: loading more starts before the end of the list.
        <div ref={sentinel} aria-hidden className="relative -top-96 h-px" />
      )}
      {isFetchingNextPage && <LoadingState rows={1} />}
      {isFetchNextPageError && results.error && (
        <ErrorState error={results.error} onRetry={() => void fetchNextPage()} />
      )}
      {fresh && view === "new" && counts && counts.new > 0 && (
        <PassDock project={project} type={search.type} count={counts.new} />
      )}
    </div>
  );
}

/** What switches and strip show: the view, its counts and the game sync. */
type Shown = { view: CastView; counts: CastCounts; synced: boolean; syncedAt: string | null };

/**
 * The list below the header: the empty state, in "All" a heading per state with its groups, otherwise the groups of the
 * selected state, as rows or cards (`layout`). `pin` pins the shown state in the URL before the first verdict.
 */
function CastBody({
  project,
  search,
  onSearchChange,
  view,
  entries,
  synced,
  empty,
  pin,
  layout,
}: {
  project: string;
  search: CastSearch;
  onSearchChange: (search: CastSearch) => void;
  view: CastView;
  entries: CastEntry[];
  synced: boolean;
  /** The project has no assets at all (with a type filter: none of this type). */
  empty: boolean;
  pin?: () => string;
  layout: CastLayout;
}) {
  const { t } = useTranslation();
  const toggle = (slug: string) =>
    onSearchChange({ ...search, open: search.open === slug ? undefined : slug });
  if (empty && search.type) {
    return <EmptyState title={t("cast.empty.type", { type: t(`assets.type.${search.type}`) })} />;
  }
  if (empty) {
    return <EmptyState title={t("cast.empty.project")} hint={t("cast.empty.projectHint")} />;
  }
  if (entries.length === 0) return <EmptyState title={t("cast.empty.state")} />;
  if (view === "all") {
    return shownStates(synced)
      .map((one) => ({ one, own: entries.filter((entry) => entry.state === one) }))
      .filter(({ own }) => own.length > 0)
      .map(({ one, own }, index, sections) => (
        <section key={one} className="grid gap-2">
          <h2 className="font-semibold text-lg">{t(stateLabelKey(one, synced))}</h2>
          <CastGroups
            entries={own}
            state={one}
            heading="h3"
            project={project}
            synced={synced}
            open={search.open}
            onToggle={toggle}
            pin={pin}
            layout={layout}
            // Cards keep counting across states.
            offset={sections.slice(0, index).reduce((sum, s) => sum + s.own.length, 0)}
          />
        </section>
      ));
  }
  return (
    <div>
      <CastGroups
        entries={entries}
        state={view}
        heading="h2"
        project={project}
        synced={synced}
        open={search.open}
        onToggle={toggle}
        pin={pin}
        layout={layout}
      />
    </div>
  );
}
