import { useQuery, useQueryClient } from "@tanstack/react-query";
import { versionQuery, versionsQuery } from "@/api";

/**
 * A single version of an asset. Coming from the detail page, the list of all versions is already in the cache: the
 * version appears from it at once, and while the list is fresh (`staleTime`) nothing is fetched. Without the list in
 * the cache (URL opened directly) only this one version loads, not the list with the metadata of all of them.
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
