import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AssetBrowser } from "@/components/asset-browser";
import { parseAssetSearch } from "@/lib/asset-search";

/** Suche über alle Projekte: dieselbe Ansicht wie die Projektseite, nur ohne Projektfilter. */
export const Route = createFileRoute("/_app/search")({
  validateSearch: parseAssetSearch,
  component: SearchPage,
});

function SearchPage() {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  return (
    <>
      <h1 className="mb-4 font-semibold text-2xl">{t("search.title")}</h1>
      <AssetBrowser search={search} onSearchChange={(next) => void navigate({ search: next })} />
    </>
  );
}
