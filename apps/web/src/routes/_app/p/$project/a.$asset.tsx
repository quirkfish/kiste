import { createFileRoute, Navigate } from "@tanstack/react-router";
import { AssetDetail } from "@/components/asset-detail/asset-detail";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { parseVersionSearch } from "@/lib/asset-version";

export const Route = createFileRoute("/_app/p/$project/a/$asset")({
  validateSearch: parseVersionSearch,
  component: AssetPage,
});

function AssetPage() {
  const { project, asset: slug } = Route.useParams();
  const { v } = Route.useSearch();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) =>
        asset.kind === "candidate_set" ? (
          // Ein Set hat keine Detailseite, sondern den Kontaktabzug; `?v=` (z. B. aus einem Kommentar) wird zum Kandidaten.
          <Navigate
            to="/p/$project/sets/$set"
            params={{ project: asset.projectSlug, set: asset.slug }}
            search={{ c: v, mark: undefined, size: undefined }}
            replace
          />
        ) : (
          <AssetDetail asset={asset} requested={v} />
        )
      }
    </AssetLoader>
  );
}
