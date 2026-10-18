import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { assetQuery } from "@/api";
import { AssetDetail } from "@/components/asset-detail/asset-detail";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { parseVersionSearch } from "@/lib/asset-version";
import { isNotFound } from "@/lib/errors";

export const Route = createFileRoute("/_app/p/$project/a/$asset")({
  validateSearch: parseVersionSearch,
  component: AssetPage,
});

function AssetPage() {
  const { project, asset: slug } = Route.useParams();
  const { v } = Route.useSearch();
  const asset = useQuery(assetQuery(project, slug));

  if (asset.isPending) return <LoadingState rows={2} />;
  if (asset.isError) {
    return isNotFound(asset.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={asset.error} onRetry={() => asset.refetch()} />
    );
  }
  return <AssetDetail asset={asset.data} requested={v} />;
}
