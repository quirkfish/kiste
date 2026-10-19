import { createFileRoute } from "@tanstack/react-router";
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
      {(asset) => <AssetDetail asset={asset} requested={v} />}
    </AssetLoader>
  );
}
