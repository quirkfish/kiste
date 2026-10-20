import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { projectsQuery } from "@/api";
import { AssetBrowser } from "@/components/asset-browser";
import { Button } from "@/components/ui/button";
import { parseAssetSearch } from "@/lib/asset-search";
import { SEARCH_FIELD_ID } from "@/lib/nav";

/**
 * Die Bibliothek: alle Assets und Kandidaten-Sets aller Projekte, dieselbe Ansicht wie die Projektseite, nur ohne
 * festes Projekt. Mit `?project=<slug>` (die Projekte der Seitenleiste) zeigt sie nur dieses Projekt. Die alte Adresse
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
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="font-semibold text-2xl">{t("library.title")}</h1>
        {search.project && (
          <ProjectHint
            slug={search.project}
            onClear={() => void navigate({ search: { ...search, project: undefined } })}
          />
        )}
      </div>
      <AssetBrowser
        search={search}
        onSearchChange={(next) => void navigate({ search: next })}
        searchFieldId={SEARCH_FIELD_ID}
      />
    </>
  );
}

/** Zeigt, dass die Bibliothek auf ein Projekt beschränkt ist; ein Klick hebt das auf. */
function ProjectHint({ slug, onClear }: { slug: string; onClear: () => void }) {
  const { t } = useTranslation();
  // Die Seitenleiste hat die Projekte schon geladen; ein unbekannter Slug steht, wie er ist.
  const projects = useQuery(projectsQuery);
  const name = projects.data?.find((p) => p.slug === slug)?.name ?? slug;

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="max-md:h-11"
      title={t("library.showAllProjects")}
      onClick={onClear}
    >
      {t("library.project", { name })}
      <XIcon />
    </Button>
  );
}
