import { createFileRoute, Navigate, useRouter } from "@tanstack/react-router";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { SetView } from "@/components/sets/set-view";
import { parseCandidateSearch } from "@/lib/candidates";

/**
 * Page of a candidate set (ADR 0020): the set's view (`SetView`) plus header (name, move, archive) and the single view.
 * State in the URL: `?c=` (single view), `?size=` (tile size). Is there a regular asset behind the slug? Then the URL
 * belongs to the detail page.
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
            key={asset.id} // cursor and dialog belong to one set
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
