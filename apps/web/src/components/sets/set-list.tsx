import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { candidateSetsQuery } from "@/api";
import { SetCard } from "@/components/sets/set-card";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { hardError } from "@/lib/errors";

// Auf dem Handy eine Spalte, sonst so viele, wie mit mindestens 16rem Breite passen.
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-3";

/** Die Kandidaten-Sets eines Projekts (Slug), neueste zuerst, mit „Mehr laden“. */
export function SetList({ project }: { project: string }) {
  const { t } = useTranslation();
  const sets = useInfiniteQuery(candidateSetsQuery(project));

  if (sets.isPending) return <LoadingState rows={4} className={GRID} rowClassName="h-56" />;
  if (hardError(sets)) return <ErrorState error={sets.error} onRetry={() => sets.refetch()} />;
  const items = sets.data.pages.flatMap((page) => page.items);
  if (items.length === 0) {
    return <EmptyState title={t("sets.empty")} hint={t("sets.emptyHint")} />;
  }
  return (
    <>
      <ul className={GRID} aria-label={t("sets.title")}>
        {items.map((set) => (
          <SetCard key={set.id} set={set} />
        ))}
      </ul>
      {sets.isFetchNextPageError && sets.error && (
        <div className="mt-3">
          <ErrorState error={sets.error} onRetry={() => void sets.fetchNextPage()} />
        </div>
      )}
      {sets.hasNextPage && (
        <Button
          variant="outline"
          className="mt-3"
          disabled={sets.isFetchingNextPage}
          onClick={() => void sets.fetchNextPage()}
        >
          {t("sets.loadMore")}
        </Button>
      )}
    </>
  );
}
