import { useInfiniteQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { auditQuery } from "@/api";
import { AuditFilters } from "@/components/audit/audit-filters";
import { AuditGrid } from "@/components/audit/audit-grid";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { type AuditSearch, changeAuditSearch, parseAuditSearch, rangeStart } from "@/lib/audit";
import { hardError } from "@/lib/errors";

/**
 * Das Audit-Log (F-75, ADR 0018), nur für Admins: Das Tor des Verwaltungsbereichs (`admin.tsx`) zeigt allen anderen die
 * 404-Seite, der Server antwortet ihnen mit 403 `admin_required`. Die Filter stehen in der Adresse.
 */
export const Route = createFileRoute("/_app/admin/audit")({
  validateSearch: parseAuditSearch,
  component: AuditPage,
});

/**
 * Beginn des Zeitraums, einmal je Filterstand berechnet: Ein bei jedem Rendern neuer Zeitpunkt wäre jedes Mal ein neuer
 * Abfrageschlüssel. „Mehr laden“ und „Erneut versuchen“ behalten ihn, eine Änderung der Filter rechnet neu.
 */
function useFrom(search: AuditSearch) {
  const key = JSON.stringify(search);
  const [stamp, setStamp] = useState(() => ({ key, from: rangeStart(search.range, Date.now()) }));
  if (stamp.key === key) return stamp.from;
  const next = { key, from: rangeStart(search.range, Date.now()) };
  setStamp(next);
  return next.from;
}

function AuditPage() {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const from = useFrom(search);
  const list = useInfiniteQuery(auditQuery(search, from));
  const change = (patch: Record<string, unknown>) =>
    void navigate({ search: (current) => changeAuditSearch(current, patch) });

  return (
    <div className="max-w-6xl">
      <h1 className="mb-2 font-semibold text-2xl">{t("audit.title")}</h1>
      <p className="mb-4 max-w-3xl text-muted-foreground text-sm">{t("audit.intro")}</p>
      <AuditFilters search={search} onChange={change} />
      {list.isPending ? (
        <LoadingState rows={5} rowClassName="h-12" />
      ) : hardError(list) ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.data.pages[0]?.items.length === 0 ? (
        <EmptyState
          title={t("audit.empty.title")}
          hint={t(search.range ? "audit.empty.hintRange" : "audit.empty.hint")}
        />
      ) : (
        <div className="grid gap-3">
          <AuditGrid
            events={list.data.pages.flatMap((page) => page.items)}
            onTarget={(target) => change({ target })}
          />
          {list.isFetchNextPageError ? (
            <ErrorState error={list.error} onRetry={() => void list.fetchNextPage()} />
          ) : (
            list.hasNextPage && (
              <Button
                variant="outline"
                className="justify-self-center"
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {list.isFetchingNextPage ? t("audit.loadingMore") : t("audit.loadMore")}
              </Button>
            )
          )}
        </div>
      )}
    </div>
  );
}
