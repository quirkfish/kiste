import { createFileRoute, Navigate } from "@tanstack/react-router";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { FinalePage } from "@/components/sets/finale/finale-page";
import { parseFinaleSearch } from "@/lib/finale";

/**
 * Das Finale eines Kandidaten-Sets (F-26, ADR 0012): die Favoriten nebeneinander vergleichen, den Besten wählen, Punkte
 * setzen und entscheiden. Zustand in der Adresse: `?c=3,11,18`, die verglichenen Favoriten (zwei bis vier). `$set_`: Das Finale
 * liegt unter dem Kontaktabzug (`…/sets/$set/finale`), ersetzt ihn aber, statt in ihm zu stehen. Es füllt die Fläche und
 * scrollt selbst (links die Karten, rechts die Entscheidung). Hinter dem Slug steht ein normales Asset? Dann gehört die
 * Adresse der Detailseite.
 */
export const Route = createFileRoute("/_app/p/$project/sets/$set_/finale")({
  validateSearch: parseFinaleSearch,
  staticData: { bleed: true },
  component: FinaleRoute,
});

function FinaleRoute() {
  const { project, set: slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) =>
        asset.kind === "candidate_set" ? (
          <FinalePage
            key={asset.id} // Wahl und Punkte gehören zu einem Set
            set={asset}
            search={search}
            onSearchChange={(next, options) =>
              void navigate({ search: next, replace: options?.replace })
            }
          />
        ) : (
          <Navigate
            to="/p/$project/a/$asset"
            params={{ project: asset.projectSlug, asset: asset.slug }}
            search={{ v: undefined }}
            replace
          />
        )
      }
    </AssetLoader>
  );
}
