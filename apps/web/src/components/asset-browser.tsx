import type { SearchHit } from "@kiste/api";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { assetSearchQuery, projectsQuery } from "@/api";
import { AssetCard, CARD_GRID } from "@/components/asset-card";
import { AssetFilters } from "@/components/asset-filters";
import { SetHitCard } from "@/components/sets/set-hit-card";
import { SetHitRow } from "@/components/sets/set-hit-row";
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
 * Projektansicht und Suche in einem: Filterleiste und Raster mit endlosem Scrollen. Mit `project` (Slug)
 * zeigt sie dessen Assets, ohne alle Projekte (dann mit Projektname am Treffer und dem Filter „Art“, mit dem die
 * Suche statt Assets Kandidaten-Sets findet; die Projektansicht hat für Sets einen eigenen Reiter). Der Zustand
 * `search` gehört der Adresse; `onSearchChange` bekommt den neuen.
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
  // Ein `kind` in der Adresse einer Projektansicht gilt dort nicht.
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
  const narrowed = Boolean(search.q) || activeFilters(search) > 0;
  // Die Suche über alle Projekte liefert ohne `kind` nur Assets: Passende Sets stehen daher als eigene Zeile darüber.
  const projectNameOf = (hit: SearchHit) =>
    projects.data?.find((p) => p.slug === hit.projectSlug)?.name ?? hit.projectSlug;
  const withSetRow = !project && Boolean(search.q) && search.kind === undefined && !issue;

  return (
    <>
      <AssetFilters
        search={search}
        onChange={change}
        showKind={!project}
        searchFieldId={searchFieldId}
      />
      {withSetRow && <SetHitRow search={search} projectName={projectNameOf} />}
      {issue ? (
        <EmptyState title={t("assets.invalid.title")} hint={t(`assets.invalid.${issue}`)} />
      ) : results.isPending ? (
        <LoadingState rows={8} className={CARD_GRID} />
      ) : hardError(results) ? (
        <ErrorState error={results.error} onRetry={() => results.refetch()} />
      ) : hits.length === 0 ? (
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
            <Button variant="outline" onClick={() => change({ q: undefined, ...NO_FILTERS })}>
              {t("assets.filters.resetAll")}
            </Button>
          )}
        </EmptyState>
      ) : (
        <>
          <ul className={CARD_GRID}>
            {hits.map((hit) => {
              const projectName = project ? undefined : projectNameOf(hit);
              return hit.kind === "candidate_set" ? (
                <SetHitCard key={hit.id} hit={hit} projectName={projectName} />
              ) : (
                <AssetCard key={hit.id} hit={hit} projectName={projectName} />
              );
            })}
          </ul>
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
    </>
  );
}
