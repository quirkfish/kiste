import type { AssetType, CastState } from "@kiste/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { LayoutGridIcon, ListIcon, PlayIcon } from "lucide-react";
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
 * „Alles gesehen“ (ADR 0025, Abschnitt 2): setzt die Marke des ganzen Projekts auf `asOf` der geladenen Liste, auch wenn
 * nach Typ gefiltert ist; die Schaltfläche nennt deshalb die Zahl aller neuen Assets des Projekts (`GET /cast/counts`). Der
 * Server kann die Marke nicht zurücknehmen, darum geht der Aufruf wie die Urteile erst nach 5 s raus, mit „Rückgängig“. Solange
 * er wartet, zeigt die Seite nichts mehr als neu (was neu war, steht in seinem Zustand im Spiel), und die Schaltfläche fehlt.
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
  /** Hält den gezeigten Zustand in der Adresse fest und gibt die neue Adresse zurück („Rückgängig“ führt dorthin). */
  pin: () => string;
  /**
   * Die genannte Zahl; ohne die der neuen Assets des Projekts (Seitenleiste). Am Ende des Durchgangs die Einträge seines
   * Abzugs ohne Urteil: genau die markiert `until = asOf` (ADR 0025, Nachtrag).
   */
  count?: number;
  /** Der Text der Schaltfläche (mit `count`); am Ende des Durchgangs „Rest als gesehen markieren“. */
  label?: string;
}) {
  const { t } = useTranslation();
  const projectNew = useProjectNew().byProject(project)?.new;
  // Wartet die Marke schon, gibt es nichts mehr zu markieren (`useProjectNew` zählt dann 0).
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
 * Die Gruppen eines Zustands: Überschrift (Ordner im Spiel bzw. Typ) mit Zahl und darunter Zeilen (`layout` `list`) oder
 * Karten (`grid`), je mit ihrer einen Handlung (`RowActions`). Die Urteile (ADR 0025, Abschnitt 3) stehen an der Zeile
 * oder im Aufgeklappten (`verdictPlace`), „Nehmen“ an den Kandidaten. Urteile ab Bearbeiter, Kommentieren ab Kommentator.
 * `pin` hält vor einem Urteil den gezeigten Zustand in der Adresse fest und gibt sie zurück („Rückgängig“ führt dorthin);
 * ohne `pin` gilt die aktuelle Adresse. Die Karten tragen ihre Stelle in der Liste, ab `offset + 1`.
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
          // Im Raster steht der aufgeklappte Teil unter der Karte, über die ganze Breite.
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

/** Liste oder Raster, als Umschalter im Kopf der Liste (Radiogruppe). */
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
 * „Durchgang starten · n“ unter der Liste im Zustand „Neu“ (ADR 0029, Abschnitt 6): haftet am unteren Rand des
 * scrollenden `main` (dessen Polster `p-4`/`lg:p-6` bzw. der sichere Bereich unten gleicht der negative Abstand aus).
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
  const { t } = useTranslation();
  return (
    <div
      data-slot="pass-dock"
      className="pointer-events-none sticky -bottom-[max(1rem,env(safe-area-inset-bottom))] z-10 -mx-4 -mb-[max(1rem,env(safe-area-inset-bottom))] flex justify-center bg-linear-to-b from-transparent to-55% to-muted px-4 pt-6 pb-[max(1rem,env(safe-area-inset-bottom))] lg:-bottom-6 lg:-mx-6 lg:-mb-6 lg:pb-6"
    >
      <Button asChild variant="crate" size="lg" className="pointer-events-auto">
        {/* Wie „Durchgang starten · n“ im Kopf; der Name unterscheidet die beiden. */}
        <Link
          to="/p/$project/durchgang"
          params={{ project }}
          search={{ type, at: undefined }}
          aria-label={t("cast.dock.startPass", { count })}
        >
          <PlayIcon className="fill-current" />
          {t("cast.startPass")}
          <span className="mono rounded-full bg-black/15 px-2 text-xs">{count}</span>
        </Link>
      </Button>
    </div>
  );
}

/** Was „Durchgang starten · n“ im Kopf braucht: die Zahl der neuen Assets und den Typfilter der Liste, den er mitnimmt. */
export type StartPass = { count: number; type?: AssetType };

/**
 * Die Besetzung eines Projekts (ADR 0025, Abschnitt 1; Aussehen ADR 0029, Abschnitt 6): der Kopf (`head`, mit
 * „Durchgang starten · n“), die Schalter mit dem Bestandsstreifen, der Abgleich mit dem Spiel (ohne ihn der Hinweis), der
 * Typ als Umschalter, das Suchfeld, „… als gesehen markieren“ und darunter die Liste mit Gruppen, endlos geblättert wie
 * die Bibliothek. Ohne `?state=` gilt der erste nicht leere Zustand; dafür fragt die Seite erst die Zahlen
 * (`castCountsQuery`), dann die Einträge. Der Zustand der Ansicht gehört der Adresse; `onSearchChange` bekommt den neuen.
 */
export function CastList({
  project,
  projectName = project,
  search,
  onSearchChange,
  head,
}: {
  project: string;
  /** Der Name für den Hinweis von „Alles gesehen“. */
  projectName?: string;
  search: CastSearch;
  onSearchChange: (search: CastSearch) => void;
  /**
   * Der Kopf über allem; er bekommt „Durchgang starten“, sobald es Neues gibt: mit Typfilter die Zahl der Liste (sie
   * kennt die wartenden Urteile), ohne ihn vorab die des Projekts (`useProjectNew`), bis die Liste da ist.
   */
  head?: (pass: StartPass | undefined) => ReactNode;
}) {
  const mayWrite = useCan(project, "write");
  const held = useHeldActions();
  // Wartet „Alles gesehen“ oder ist es unterwegs, zeigt die Seite schon nichts mehr als neu (`useProjectNew`).
  const seenHeld = seenProjectSlugs(held).has(project);
  // Ein Urteil, das wartet oder unterwegs ist, nimmt sein Asset schon aus „Neu“: Es steht in seinem Zustand im Spiel, wie
  // bei „Alles gesehen“, und „Rückgängig“ bringt es zurück.
  const judged = judgedAssetIds(held);
  const unNew = (entry: CastEntry): CastEntry =>
    entry.state === "new" && judged.has(entry.assetId)
      ? { ...entry, state: entry.usage.state }
      : entry;
  const router = useRouter();
  const [layout, setLayout] = useCastLayout(search.type);
  // Ob „… als gesehen markieren“ etwas zu markieren hat (die Zahl des ganzen Projekts, `MarkSeen`).
  const projectNew = useProjectNew().byProject(project)?.new ?? 0;
  // Was neu war, zeigt die Seite in seinem Zustand im Spiel (`usage.state`); dafür braucht sie alle neuen Einträge.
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
  // Die Zahlen nach „Alles gesehen“ bzw. nach den wartenden Urteilen an geladenen neuen Einträgen (`judgedNew`). Die Zahlen
  // vorab (für den vorgewählten Zustand) kennen die Urteile nicht: Die Ansicht bleibt bei „Neu“, bis die Urteile angekommen sind.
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
  // Die Zahlen vorab braucht es ohne `?state=` (für den ersten nicht leeren Zustand) und bei einem Spiel-Zustand: Ohne Abgleich
  // hat der keinen Schalter und gilt wie keiner.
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

  // Die Zahlen der zuletzt gezeigten Liste: Solange nach einem Wechsel von Typ oder Zustand die neue lädt, bleiben
  // Schalter, Streifen und Umschalter stehen (und der Fokus darin), statt mit der Liste zu verschwinden.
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
  // Ohne `?state=` richtet sich die Ansicht nach den Zahlen und spränge nach jedem Neuladen (etwa von „Neu“ zu „Wartet auf
  // dich“). „Alles gesehen“ und das erste Urteil halten deshalb den gezeigten Zustand in der Adresse fest (ADR 0025,
  // Nachtrag); danach auch „Rückgängig“.
  const pin = () => {
    const pinned = { ...search, state: view };
    onSearchChange(pinned);
    return router.buildLocation({ to: "/p/$project", params: { project }, search: pinned }).href;
  };
  // Bis die Liste da ist, nennt der Kopf die Zahl des Projekts; mit Typfilter wartet er auf die Liste.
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
        // Liegt 24 rem höher, als er steht: So beginnt das Nachladen vor dem Ende der Liste.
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

/** Was Schalter und Streifen zeigen: die Ansicht, ihre Zahlen und der Abgleich. */
type Shown = { view: CastView; counts: CastCounts; synced: boolean; syncedAt: string | null };

/**
 * Die Liste unter dem Kopf: der Leerzustand, in „Alle“ je Zustand eine Überschrift mit seinen Gruppen, sonst die Gruppen
 * des gewählten Zustands, als Zeilen oder Karten (`layout`). `pin` hält vor dem ersten Urteil den gezeigten Zustand in der
 * Adresse fest.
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
  /** Das Projekt hat gar keine Assets (mit Typfilter: keine dieses Typs). */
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
            // Die Karten zählen über die Zustände hinweg weiter.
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
