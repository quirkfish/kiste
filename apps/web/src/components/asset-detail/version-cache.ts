// Put changed versions (responses of `PATCH /assets/{id}/versions/{n}`) into the caches right away: version list,
// single version and candidates of a set. The library then refreshes in the background.
import type { CandidateSetDetail, Version } from "@quirkfish/kiste-api";
import type { QueryClient } from "@tanstack/react-query";
import { ASSETS_KEY, candidateSetQuery, versionQuery, versionsQuery } from "@/api";

export function applyVersions(queryClient: QueryClient, assetId: string, updated: Version[]) {
  const byNumber = new Map(updated.map((version) => [version.number, version]));
  queryClient.setQueryData<Version[]>(versionsQuery(assetId).queryKey, (list) =>
    list?.map((version) => byNumber.get(version.number) ?? version),
  );
  for (const version of updated) {
    queryClient.setQueryData(versionQuery(assetId, version.number).queryKey, version);
  }
  queryClient.setQueryData<CandidateSetDetail>(candidateSetQuery(assetId).queryKey, (detail) =>
    detail
      ? {
          ...detail,
          candidates: detail.candidates.map((candidate) => {
            const version = byNumber.get(candidate.number);
            return version ? { ...candidate, metadata: version.metadata } : candidate;
          }),
        }
      : detail,
  );
  void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
}
