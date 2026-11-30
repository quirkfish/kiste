import { ASSET_TYPES, type CastState } from "@kiste/core";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Gamepad2Icon, PlayIcon } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { castCountsQuery, castQuery } from "@/api";
import { CastCleanup } from "@/components/cast/cast-cleanup";
import { CastRow, stateLabelKey } from "@/components/cast/cast-row";
import { useProjectNew } from "@/components/cast/use-new";
import { VerdictActions } from "@/components/cast/verdict-actions";
import { judgedAssetIds, useVerdicts, verdictPlace } from "@/components/cast/verdicts";
import { CodeText } from "@/components/code-text";
import { holdAction, useHeldActions } from "@/components/sets/held";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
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
import { hardError } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { seenProjectSlugs } from "@/lib/held-actions";
import { useLoadMore } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/** Die Farbe eines Zustands in der Leiste und am oberen Rand seines Schalters (wie im Mockup zu ADR 0025). */
const STATE_BARS: Record<CastState, { bar: string; edge: string }> = {
  waiting: { bar: "bg-foreground", edge: "border-t-foreground" },
  new: { bar: "bg-signal", edge: "border-t-signal" },
  in_game: { bar: "bg-status-approved-fg", edge: "border-t-status-approved-fg" },
  needed: { bar: "bg-status-review-fg", edge: "border-t-status-review-fg" },
  left_game: { bar: "bg-status-rejected-fg", edge: "border-t-status-rejected-fg" },
  never: { bar: "bg-input", edge: "border-t-input" },
};

/**
 * Die Schalter über der Liste: je Zustand einer mit Zahl, dazu „Alle“, als Links (der Zustand steht in der Adresse). Nur
 * „Wartet auf dich“ tritt hervor, solange dort etwas ist; die übrigen Zahlen sind ruhig. Darunter eine Leiste, die zeigt,
 * wie sich das Projekt auf die Zustände verteilt.
 */
function CastSwitches({
  project,
  search,
  active,
  counts,
  synced,
}: {
  project: string;
  search: CastSearch;
  active: CastView;
  counts: CastCounts;
  synced: boolean;
}) {
  const { t } = useTranslation();
  // „Gebraucht“ (ADR 0028) nur, wenn dort etwas ist oder man gerade dort steht: Die meisten Projekte brauchen es nicht.
  const states = shownStates(synced).filter(
    (state) => state !== "needed" || counts.needed > 0 || active === "needed",
  );
  const total = states.reduce((sum, state) => sum + counts[state], 0);
  const views: { view: CastView; label: string; count: number }[] = [
    ...states.map((state) => ({
      view: state,
      label: t(stateLabelKey(state, synced)),
      count: counts[state],
    })),
    { view: "all", label: t("cast.state.all"), count: total },
  ];
  return (
    <div className="grid gap-1.5">
      <nav aria-label={t("cast.states")} className="flex flex-wrap gap-1.5">
        {views.map(({ view, label, count }) => {
          const hot = view === "waiting" && count > 0;
          return (
            <Link
              key={view}
              to="/p/$project"
              params={{ project }}
              search={{ ...search, state: view, open: undefined }}
              aria-current={view === active ? "page" : undefined}
              aria-label={t("cast.switch", { label, count })}
              data-hot={hot ? "" : undefined}
              className={cn(
                "flex min-w-28 flex-1 flex-col-reverse rounded-lg border border-t-[3px] bg-card px-2.5 py-1.5 text-muted-foreground text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring sm:flex-none",
                view !== "all" && STATE_BARS[view].edge,
                view === active && "bg-secondary text-foreground ring-1 ring-foreground",
              )}
            >
              <span className="font-medium">{label}</span>
              <span
                className={cn(
                  "font-mono font-semibold text-foreground text-xl tabular-nums leading-tight",
                  hot && "text-signal",
                )}
              >
                {count}
              </span>
            </Link>
          );
        })}
      </nav>
      {total > 0 && (
        // Rein zur Anschauung; die Zahlen stehen in den Schaltern.
        <div aria-hidden className="flex h-1.5 gap-0.5" data-testid="cast-scale">
          {states
            .filter((state) => counts[state] > 0)
            .map((state) => (
              <i
                key={state}
                className={cn("min-w-[3px] rounded-sm", STATE_BARS[state].bar)}
                style={{ flexGrow: counts[state] }}
              />
            ))}
        </div>
      )}
    </div>
  );
}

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

/** Der Hinweis ohne Abgleich: wie man ihn einschaltet (`kiste init`, `kiste sync`); was zwischen Backticks steht, ist Code. */
function UnsyncedHint() {
  const { t } = useTranslation();
  return (
    <div role="note" className="grid gap-1 rounded-lg border border-dashed p-3 text-sm">
      <p className="flex items-center gap-1.5 font-medium">
        <Gamepad2Icon className="size-4" aria-hidden />
        {t("cast.unsynced.title")}
      </p>
      <p className="text-muted-foreground">
        <CodeText text={t("cast.unsynced.hint")} />
      </p>
    </div>
  );
}

/**
 * Die Gruppen eines Zustands: Überschrift (Ordner im Spiel bzw. Typ) und Zeilen, mit den Urteilen (ADR 0025, Abschnitt 3):
 * an der Zeile oder im Aufgeklappten (`verdictPlace`), „Nehmen“ an den Kandidaten. Urteile ab Bearbeiter, Kommentieren ab
 * Kommentator. `pin` hält vor einem Urteil den gezeigten Zustand in der Adresse fest und gibt sie zurück („Rückgängig“ führt
 * dorthin); ohne `pin` gilt die aktuelle Adresse.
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
}: {
  entries: CastEntry[];
  state: CastState;
  heading: "h2" | "h3";
  project: string;
  synced: boolean;
  open: string | undefined;
  onToggle: (slug: string) => void;
  pin?: () => string;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(project, "write");
  const mayComment = useCan(project, "comment");
  const verdicts = useVerdicts(pin);
  const label = (key: string) =>
    groupsByDir(state) ? key || t("cast.group.root") : t(`assets.type.${key}`);
  return castGroups(entries, state, label).map((group) => (
    <section key={group.key} data-cast-group={group.key} className="mt-3">
      <Heading
        className={cn(
          "px-0.5 pb-1.5 font-semibold text-muted-foreground text-xs tracking-wider",
          groupsByDir(state) && group.key ? "font-mono" : "uppercase",
        )}
      >
        {label(group.key)}
      </Heading>
      <ul className="grid">
        {group.entries.map((entry) => {
          const place = verdictPlace(entry);
          const actions = place !== "none" && (
            <VerdictActions
              entry={entry}
              project={project}
              mayWrite={mayWrite}
              mayComment={mayComment}
              verdicts={verdicts}
              onCommented={pin}
            />
          );
          return (
            <CastRow
              key={entry.assetId}
              entry={entry}
              project={project}
              synced={synced}
              open={open === entry.slug}
              onToggle={() => onToggle(entry.slug)}
              actions={place === "row" ? actions : undefined}
              detailActions={place === "details" ? actions : undefined}
              onTake={mayWrite ? (number) => verdicts.take(entry, number) : undefined}
            />
          );
        })}
      </ul>
    </section>
  ));
}

/**
 * Die Besetzung eines Projekts (ADR 0025, Abschnitt 1): der Abgleich mit dem Spiel (ohne ihn der Hinweis), die Schalter,
 * der Filter nach Typ und die Liste mit Gruppen, endlos geblättert wie die Bibliothek. Ohne `?state=` gilt der erste nicht
 * leere Zustand; dafür fragt die Seite erst die Zahlen (`castCountsQuery`), dann die Einträge. Der Zustand der Ansicht gehört
 * der Adresse; `onSearchChange` bekommt den neuen.
 */
export function CastList({
  project,
  projectName = project,
  search,
  onSearchChange,
}: {
  project: string;
  /** Der Name für den Hinweis von „Alles gesehen“. */
  projectName?: string;
  search: CastSearch;
  onSearchChange: (search: CastSearch) => void;
}) {
  const { t, i18n } = useTranslation();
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

  if (view === undefined) {
    if (hardError(probe)) {
      return <ErrorState error={probe.error} onRetry={() => probe.refetch()} />;
    }
    return <LoadingState rows={4} />;
  }
  if (results.isPending) return <LoadingState rows={4} />;
  if (hardError(results)) {
    return <ErrorState error={results.error} onRetry={() => results.refetch()} />;
  }

  const first = results.data.pages[0];
  const loaded = results.data.pages.flatMap((page) => page.items);
  const entries = seenHeld
    ? [
        ...loaded.filter((entry) => entry.state !== "new"),
        ...movedNew.filter((entry) => state === undefined || entry.state === state),
      ].sort((a, b) => (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : 0))
    : loaded.map(unNew).filter((entry) => state === undefined || entry.state === state);
  const synced = first?.syncedAt != null;
  const rawCounts = first?.counts ?? {
    waiting: 0,
    new: 0,
    in_game: 0,
    needed: 0,
    left_game: 0,
    never: 0,
  };
  const counts = hideNew(
    rawCounts,
    loaded.filter((entry) => entry.state === "new" && judged.has(entry.assetId)),
  );
  const empty = Object.values(rawCounts).every((count) => count === 0);
  const toggle = (slug: string) =>
    onSearchChange({ ...search, open: search.open === slug ? undefined : slug });
  // Ohne `?state=` richtet sich die Ansicht nach den Zahlen und spränge nach jedem Neuladen (etwa von „Neu“ zu „Wartet auf
  // dich“). „Alles gesehen“ und das erste Urteil halten deshalb den gezeigten Zustand in der Adresse fest (ADR 0025,
  // Nachtrag); danach auch „Rückgängig“.
  const pin = () => {
    const pinned = { ...search, state: view };
    onSearchChange(pinned);
    return router.buildLocation({ to: "/p/$project", params: { project }, search: pinned }).href;
  };
  const pinFirst = search.state === undefined ? pin : undefined;

  return (
    <div className="grid gap-4">
      {first?.syncedAt ? (
        <p className="text-muted-foreground text-sm">
          {t("cast.synced", { when: formatRelative(first.syncedAt, i18n.language) })}
        </p>
      ) : (
        <UnsyncedHint />
      )}
      <div className="grid gap-3">
        <CastSwitches
          project={project}
          search={search}
          active={view}
          counts={counts}
          synced={synced}
        />
        <label className="flex max-w-xs items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t("cast.type")}</span>
          <select
            value={search.type ?? ""}
            onChange={(event) =>
              onSearchChange({
                ...search,
                type: ASSET_TYPES.find((type) => type === event.target.value),
                open: undefined,
              })
            }
            className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring max-lg:h-11 lg:text-[13px]"
          >
            <option value="">{t("cast.anyType")}</option>
            {ASSET_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`assets.type.${type}`)}
              </option>
            ))}
          </select>
        </label>
        {synced && mayWrite && (view === "left_game" || view === "never") && counts[view] > 0 && (
          <CastCleanup project={project} state={view} type={search.type} count={counts[view]} />
        )}
      </div>
      {first && (counts.new > 0 || projectNew > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {counts.new > 0 && (
            <Button asChild>
              <Link
                to="/p/$project/durchgang"
                params={{ project }}
                search={{ type: search.type, at: undefined }}
              >
                <PlayIcon />
                {t("cast.startPass", { count: counts.new })}
              </Link>
            </Button>
          )}
          <MarkSeen project={project} name={projectName} asOf={first.asOf} pin={pin} />
        </div>
      )}
      {empty && !search.type ? (
        <EmptyState title={t("cast.empty.project")} hint={t("cast.empty.projectHint")} />
      ) : entries.length === 0 ? (
        <EmptyState title={t("cast.empty.state")} />
      ) : view === "all" ? (
        shownStates(synced).map((one) => {
          const own = entries.filter((entry) => entry.state === one);
          if (own.length === 0) return null;
          return (
            <section key={one}>
              <h2 className="font-semibold text-lg">{t(stateLabelKey(one, synced))}</h2>
              <CastGroups
                entries={own}
                state={one}
                heading="h3"
                project={project}
                synced={synced}
                open={search.open}
                onToggle={toggle}
                pin={pinFirst}
              />
            </section>
          );
        })
      ) : (
        <div>
          <CastGroups
            entries={entries}
            state={view}
            heading="h2"
            project={project}
            synced={synced}
            open={search.open}
            onToggle={toggle}
            pin={pinFirst}
          />
        </div>
      )}
      {hasNextPage && !isFetchNextPageError && (
        // Liegt 24 rem höher, als er steht: So beginnt das Nachladen vor dem Ende der Liste.
        <div ref={sentinel} aria-hidden className="relative -top-96 h-px" />
      )}
      {isFetchingNextPage && <LoadingState rows={1} />}
      {isFetchNextPageError && results.error && (
        <ErrorState error={results.error} onRetry={() => void fetchNextPage()} />
      )}
    </div>
  );
}
