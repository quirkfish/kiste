import { createFileRoute, Navigate } from "@tanstack/react-router";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { ContactSheet } from "@/components/sets/contact-sheet";
import { parseCandidateSearch } from "@/lib/candidates";

/**
 * Kontaktabzug eines Kandidaten-Sets. Zustand (Filter, Einzelansicht, Kachelgröße) steht in der Adresse: `?mark=`, `?c=`,
 * `?size=`. Hinter dem Slug steht ein normales Asset? Dann gehört die Adresse der Detailseite.
 */
export const Route = createFileRoute("/_app/p/$project/sets/$set")({
  validateSearch: parseCandidateSearch,
  component: SetPage,
});

function SetPage() {
  const { project, set: slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) =>
        asset.kind === "candidate_set" ? (
          <ContactSheet
            key={asset.id} // Auswahl und Cursor gehören zu einem Set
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
