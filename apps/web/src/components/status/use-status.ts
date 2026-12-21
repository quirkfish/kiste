// Status changes of a version. The mutation belongs to the place that triggers it (actions in the page header) so an
// error shows up there; afterwards history, versions, asset, list and search reload.

import type { VersionStatus } from "@kiste/core";
import { unwrap } from "@quirkfish/kiste-api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { client, refreshAfterStatus } from "@/api";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/**
 * Sets the status of version `number`, optionally with a reason. Refreshes after an error too, since the state may have
 * changed. It is a decision: offline it fails immediately instead of pausing (`NEVER_PAUSE`).
 */
export function useSetStatus(assetId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    ...NEVER_PAUSE,
    mutationFn: async (input: { number: number; status: VersionStatus; reason?: string }) =>
      unwrap(
        await client.api.POST("/assets/{id}/versions/{n}/status", {
          params: { path: { id: assetId, n: input.number } },
          body: { status: input.status, reason: input.reason },
        }),
      ),
    onSettled: () => refreshAfterStatus(queryClient),
  });
}
