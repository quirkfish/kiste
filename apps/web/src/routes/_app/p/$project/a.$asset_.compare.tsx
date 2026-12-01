import { createFileRoute } from "@tanstack/react-router";
import { AssetLoader } from "@/components/asset-detail/asset-loader";
import { VersionCompare } from "@/components/asset-detail/version-compare";
import { parseCompareSearch } from "@/lib/asset-compare";

// `$asset_`: the comparison lives below the detail page (`…/a/$asset/compare`) but replaces it instead of nesting in it.
export const Route = createFileRoute("/_app/p/$project/a/$asset_/compare")({
  validateSearch: parseCompareSearch,
  component: ComparePage,
});

function ComparePage() {
  const { project, asset: slug } = Route.useParams();
  const { a, b } = Route.useSearch();
  return (
    <AssetLoader project={project} slug={slug}>
      {(asset) => <VersionCompare asset={asset} a={a} b={b} />}
    </AssetLoader>
  );
}
