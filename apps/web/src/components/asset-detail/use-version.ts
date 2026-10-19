import { useQuery, useQueryClient } from "@tanstack/react-query";
import { versionQuery, versionsQuery } from "@/api";

/**
 * Eine einzelne Version eines Assets. Kommt man von der Detailseite, liegt die Liste aller Versionen schon im
 * Cache: Die Version erscheint daraus sofort, und solange die Liste frisch ist (`staleTime`), fragt niemand
 * nach. Ohne Liste im Cache (Adresse direkt geöffnet) lädt nur diese eine Version, nicht die Liste mit den
 * Metadaten aller.
 */
export function useVersion(assetId: string, number: number) {
  const queryClient = useQueryClient();
  const list = versionsQuery(assetId).queryKey;
  return useQuery({
    ...versionQuery(assetId, number),
    initialData: () => queryClient.getQueryData(list)?.find((version) => version.number === number),
    initialDataUpdatedAt: () => queryClient.getQueryState(list)?.dataUpdatedAt,
  });
}
