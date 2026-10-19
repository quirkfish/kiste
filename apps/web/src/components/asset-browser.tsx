import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { assetSearchQuery, projectsQuery } from "@/api";
import { AssetCard } from "@/components/asset-card";
import { AssetFilters } from "@/components/asset-filters";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  type AssetSearch,
  activeFilters,
  changeAssetSearch,
  NO_FILTERS,
  type SearchPatch,
} from "@/lib/asset-search";
import { hardError } from "@/lib/errors";

// Zwei Spalten auf dem Handy, ab `sm` so viele, wie mit mindestens 11rem Breite passen.
const GRID = "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]";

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
 * zeigt sie dessen Assets, ohne alle Projekte (dann mit Projektname am Treffer). Der Zustand `search`
 * gehört der Adresse; `onSearchChange` bekommt den neuen.
 */
export function AssetBrowser({
  project,
  search,
  onSearchChange,
}: {
  project?: string;
  search: AssetSearch;
  onSearchChange: (search: AssetSearch) => void;
}) {
  const { t } = useTranslation();
  const results = useInfiniteQuery(assetSearchQuery(search, project));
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

  return (
    <>
      <AssetFilters search={search} onChange={change} />
      {results.isPending ? (
        <LoadingState rows={8} className={GRID} />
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
          <ul className={GRID}>
            {hits.map((hit) => (
              <AssetCard
                key={hit.id}
                hit={hit}
                projectName={
                  project
                    ? undefined
                    : (projects.data?.find((p) => p.slug === hit.projectSlug)?.name ??
                      hit.projectSlug)
                }
              />
            ))}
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
