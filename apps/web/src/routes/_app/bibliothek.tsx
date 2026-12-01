import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AssetBrowser } from "@/components/asset-browser";
import { parseAssetSearch } from "@/lib/asset-search";
import { SEARCH_FIELD_ID } from "@/lib/nav";

/**
 * The library (ADR 0012): all assets and candidate sets of all projects in one list, with the on-demand search. With
 * `?project=<slug>` (the sidebar's projects) it shows only that project, which is also a facet. The old URL `/search`
 * redirects here.
 */
export const Route = createFileRoute("/_app/bibliothek")({
  validateSearch: parseAssetSearch,
  component: LibraryPage,
});

function LibraryPage() {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <>
      <h1 className="mb-4 font-semibold text-2xl">{t("library.title")}</h1>
      <AssetBrowser
        search={search}
        onSearchChange={(next) => void navigate({ search: next })}
        searchFieldId={SEARCH_FIELD_ID}
      />
    </>
  );
}
