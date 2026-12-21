import type { Asset } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { assetQuery } from "@/api";
import { ErrorState, LoadingState, NotFound } from "@/components/states";
import { hardError, isNotFound } from "@/lib/errors";

/**
 * Loads the asset at `project-slug/asset-slug`, showing the loading state meanwhile, the 404 page for an unknown URL,
 * otherwise the error (`hardError`: if only the refresh fails, the page keeps showing the last state); with the asset it
 * calls `children`.
 */
export function AssetLoader({
  project,
  slug,
  children,
}: {
  project: string;
  slug: string;
  children: (asset: Asset) => ReactNode;
}) {
  const asset = useQuery(assetQuery(project, slug));

  if (asset.isPending) return <LoadingState rows={2} />;
  if (hardError(asset)) {
    return isNotFound(asset.error) ? (
      <NotFound />
    ) : (
      <ErrorState error={asset.error} onRetry={() => asset.refetch()} />
    );
  }
  return children(asset.data);
}
