import { createFileRoute, Navigate, useRouter } from "@tanstack/react-router";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { SetView } from "@/components/sets/set-view";
import { parseCandidateSearch } from "@/lib/candidates";

/**
 * Seite eines Kandidaten-Sets (ADR 0020): die Ansicht des Sets (`SetView`), dazu Kopf (Name, Verschieben, Archivieren) und
 * die Einzelansicht. Zustand in der Adresse: `?c=` (Einzelansicht), `?size=` (Kachelgröße). Hinter dem Slug steht ein
 * normales Asset? Dann gehört die Adresse der Detailseite.
 */
export const Route = createFileRoute("/_app/p/$project/sets/$set")({
  validateSearch: parseCandidateSearch,
  component: SetPage,
});

function SetPage() {
  const { project, set: slug } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) =>
        asset.kind === "candidate_set" ? (
          <SetView
            key={asset.id} // Cursor und Dialog gehören zu einem Set
            set={asset}
            search={search}
            onSearchChange={(next, options) =>
              void navigate({ search: next, replace: options?.replace })
            }
            returnTo={() => router.state.location.href}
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
