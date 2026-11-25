import type { SearchHit } from "@kiste/api";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { assetSearchQuery, projectsQuery } from "@/api";
import { AssetCard, CARD_GRID, type HitPick } from "@/components/asset-card";
import { AssetFilters } from "@/components/asset-filters";
import { AgentView } from "@/components/library/agent-view";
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
} from "@/lib/asset-search";
import { hardError } from "@/lib/errors";
import { useNoProjects } from "@/lib/projects";
import { hitSheet } from "@/lib/sprite-sheet";

/** Ruft `onVisible` auf, solange das Element im sichtbaren Bereich oder bis 24 rem davor liegt. */
function useLoadMore(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onVisible);
  callback.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    // Ein neuer Beobachter meldet den Stand sofort: Füllt die Seite den Bildschirm noch nicht, lädt
    // sie weiter, ohne dass jemand scrollen muss.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) callback.current();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);
  return ref;
}

/**
 * Die Bibliothek und die Projektansicht in einem (ADR 0012): Suchfeld und Facetten, Trefferliste als Tabelle oder Raster mit
 * endlosem Scrollen, Vorschau (Quick Look), Auswahlleiste, Agent-Sicht und der Brief „Nichts Passendes dabei?“. Mit `project`
 * (Slug) zeigt sie dessen Assets; ohne Projekt alle, Assets und Kandidaten-Sets in einer Liste. Der Zustand `search` gehört
 * der Adresse; `onSearchChange` bekommt den neuen. Auswahl, Cursor und Vorschau sind flüchtig und gehören der Ansicht.
 *
 * Tastatur (über `useShortcuts`): `j`/`k` Treffer, Leertaste die Vorschau, `x` auswählen, Enter öffnen, Esc schließt die
 * Vorschau; im Suchfeld führt ↓ zu den Treffern. Der Cursor ist der hervorgehobene Treffer; der Fokus eines Elements in
 * der Zeile macht sie zum Cursor, und `j`/`k` ziehen den Fokus mit, wenn er schon in der Liste liegt.
 */
export function AssetBrowser({
  project,
  search: requested,
  onSearchChange,
  searchFieldId,
}: {
  project?: string;
  search: AssetSearch;
  onSearchChange: (search: AssetSearch) => void;
  /** `id` des Suchfelds, damit ⌘K es findet (siehe `SEARCH_FIELD_ID`); nur die Bibliothek setzt sie. */
  searchFieldId?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Ein `kind` in der Adresse einer Projektansicht gilt dort nicht: Sie hat ihre Reiter für Sets.
  const search = project ? { ...requested, kind: undefined } : requested;
  // Was der Server mit 422 ablehnte (zu langer Suchbegriff, ungültiger Tag), zeigt die Ansicht als Hinweis, ohne zu fragen.
  const issue = searchIssue(search);
  const results = useInfiniteQuery({ ...assetSearchQuery(search, project), enabled: !issue });
  // Für den Projektnamen am Treffer; die Seitenleiste hat die Projekte schon geladen.
  const projects = useQuery({ ...projectsQuery, enabled: !project });
  const change = (patch: SearchPatch) => onSearchChange(changeAssetSearch(search, patch));

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = results;
  const sentinel = useLoadMore(
    () => void fetchNextPage(),
    hasNextPage && !isFetchingNextPage && !isFetchNextPageError,
  );

  const hits = results.data?.pages.flatMap((page) => page.items) ?? [];
  // Verworfene Assets stehen bei „Freigegebene zuerst“ am Ende, bleiben aber in der Liste; die Bibliothek blendet sie aus, solange
  // man sie nicht verlangt (auch der Status „Verworfen“ verlangt sie).
  const hideRejected = !search.withRejected && search.status !== "rejected";
  const visible = hideRejected ? hits.filter((hit) => hit.status !== "rejected") : hits;
  const hidden = hits.length - visible.length;
  const approved = visible.filter((hit) => hit.status === "approved").length;
  const narrowed = Boolean(search.q) || activeFilters(search) > 0;
  // Die ganze Bibliothek einer Person ohne Projekt ist leer, mit oder ohne Filter: Das sagt der Leerzustand.
  const noAccess = useNoProjects() && !project;
  const grid = search.view !== "list";
  const projectNameOf = (hit: SearchHit) =>
    project
      ? undefined
      : (projects.data?.find((p) => p.slug === hit.projectSlug)?.name ?? hit.projectSlug);

  // Cursor, Auswahl und Vorschau. Der Cursor ist ohne Wahl der erste Treffer: So wirkt die Leertaste gleich.
  const [cursorId, setCursorId] = useState<string>();
  const cursor = visible.find((hit) => hit.id === cursorId) ?? visible[0];
  // Die Auswahl hält die Treffer selbst: Sie überlebt neue Suchen, die Referenzen bleiben gültig.
  const [selected, setSelected] = useState<ReadonlyMap<string, SearchHit>>(new Map());
  const [selectionTouched, setSelectionTouched] = useState(false);
  const [preview, setPreview] = useState<{ focus: boolean }>();
  const opener = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [moved, setMoved] = useState("");
  // „Alle abspielen“ der Sprite-Karten: Startzeit des gemeinsamen Takts, sonst `null`.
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

  /** Setzt den Cursor auf `hit`; der Fokus folgt, wenn er schon in der Liste liegt, sonst scrollt die Zeile ins Bild. */
  function moveTo(hit: SearchHit, position: number) {
    setCursorId(hit.id);
    setMoved(t("library.moved", { name: hit.name, position, total: visible.length }));
    const row = list.current?.querySelector<HTMLElement>(`[data-hit-id="${CSS.escape(hit.id)}"]`);
    if (list.current?.contains(document.activeElement)) {
      row?.querySelector<HTMLElement>("a[data-hit-name]")?.focus();
    } else {
      row?.scrollIntoView?.({ block: "nearest" });
    }
  }
  function step(direction: 1 | -1) {
    if (!cursor) return;
    const index = visible.indexOf(cursor) + direction;
    const next = visible[index];
    if (next) moveTo(next, index + 1);
    else if (direction === 1 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }
  function open(hit: SearchHit) {
    // Enter auf einem Kästchen oder einer Auswahl gehört ihnen.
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
                  // Lag der Fokus in der Vorschau, kehrt er zu dem zurück, was sie geöffnet hat.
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
          inProject={Boolean(project)}
          searchFieldId={searchFieldId}
          onArrowDown={() => list.current?.querySelector<HTMLElement>("[data-hit-name]")?.focus()}
        />
        {!issue && (
          <div className="mb-4">
            <AgentView search={search} project={project} />
          </div>
        )}
        {!project && !search.q && <RecentAssets project={search.project} />}
        {/* Auswahl und Cursor werden angesagt: Die Auswahlleiste ist nicht immer da, die Ansage immer. */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {selectionText}
        </p>
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {moved}
        </p>
        <div ref={list}>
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
                  hint={t(
                    narrowed
                      ? "assets.noMatchHint"
                      : project
                        ? "assets.emptyHint"
                        : "assets.emptyHintSearch",
                  )}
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
                  <ul className={CARD_GRID}>
                    {visible.map((hit) =>
                      hit.kind === "candidate_set" ? (
                        <SetHitCard
                          key={hit.id}
                          hit={hit}
                          projectName={projectNameOf(hit)}
                          {...pick(hit)}
                        />
                      ) : (
                        <AssetCard
                          key={hit.id}
                          hit={hit}
                          projectName={projectNameOf(hit)}
                          {...pick(hit)}
                        />
                      ),
                    )}
                  </ul>
                </PlayAllProvider>
              ) : (
                <HitTable
                  hits={visible}
                  projectName={projectNameOf}
                  cursor={cursor?.id}
                  selected={selectedIds}
                  onCurrent={setCursor}
                  onToggle={toggle}
                  onPreview={openPreview}
                />
              )}
              {hasNextPage && !isFetchNextPageError && (
                // Liegt 24 rem höher, als er steht: So beginnt das Nachladen vor dem Ende der Liste.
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
          <NeedBrief search={search} project={project} refs={selection.map((hit) => hit.ref)} />
        )}
        {selection.length > 0 && <SelectionBar selection={selection} onClear={clearSelection} />}
      </div>
      {preview && cursor && (
        <QuickLook hit={cursor} focusOnOpen={preview.focus} onClose={closePreview} />
      )}
    </div>
  );
}
