import type { Asset } from "@kiste/api";
import { useQueryClient } from "@tanstack/react-query";
import { ASSETS_KEY, assetQuery } from "@/api";

/**
 * Nach einer Änderung am Asset: das gelieferte Asset sofort unter seiner Adresse eintragen und alles auffrischen,
 * was Assets zeigt (Liste, Suche, Thumbnails, Versionen).
 */
export function useAssetUpdate() {
  const queryClient = useQueryClient();
  return async (asset: Asset) => {
    queryClient.setQueryData(assetQuery(asset.projectSlug, asset.slug).queryKey, asset);
    await queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
  };
}
