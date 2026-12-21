import type { Asset } from "@quirkfish/kiste-api";
import { useQueryClient } from "@tanstack/react-query";
import { ASSETS_KEY, assetQuery } from "@/api";

/**
 * After a change to the asset: put the returned asset under its URL immediately and refresh everything that shows
 * assets (list, search, thumbnails, versions). The refresh runs in the background: whoever saves the change does not
 * wait for every open list to reload (with many pages that is many requests).
 */
export function useAssetUpdate() {
  const queryClient = useQueryClient();
  return (asset: Asset) => {
    queryClient.setQueryData(assetQuery(asset.projectSlug, asset.slug).queryKey, asset);
    void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
  };
}
