import { createFileRoute } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AssetBrowser } from "@/components/asset-browser";
import { parseAssetSearch } from "@/lib/asset-search";
import { SEARCH_FIELD_ID } from "@/lib/nav";

/**
 * Die Bibliothek (ADR 0012): alle Assets und Kandidaten-Sets aller Projekte in einer Liste, mit der Suche nach Bedarf. Mit
 * `?project=<slug>` (die Projekte der Seitenleiste) zeigt sie nur dieses Projekt, das auch eine Facette ist. Die alte Adresse
 * `/search` leitet hierher um.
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
