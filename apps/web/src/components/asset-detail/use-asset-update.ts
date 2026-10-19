import type { Asset } from "@kiste/api";
import { useQueryClient } from "@tanstack/react-query";
import { ASSETS_KEY, assetQuery } from "@/api";

/**
 * Nach einer Änderung am Asset: das gelieferte Asset sofort unter seiner Adresse eintragen und alles auffrischen,
 * was Assets zeigt (Liste, Suche, Thumbnails, Versionen). Das Auffrischen läuft im Hintergrund: Wer die Änderung
 * speichert, wartet nicht darauf, dass jede geöffnete Liste neu lädt (bei vielen Seiten sind das viele Anfragen).
 */
export function useAssetUpdate() {
  const queryClient = useQueryClient();
  return (asset: Asset) => {
    queryClient.setQueryData(assetQuery(asset.projectSlug, asset.slug).queryKey, asset);
    void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
  };
}
