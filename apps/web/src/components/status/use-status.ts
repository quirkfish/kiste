// Statuswechsel einer Version. Die Mutation gehört der Stelle, die sie auslöst (Aktionen am Kopf der Seite), damit ein
// Fehler dort erscheint; danach laden Verlauf, Versionen, Asset, Liste und Suche neu.
import { unwrap } from "@kiste/api";
import type { VersionStatus } from "@kiste/core";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { client, refreshAfterStatus } from "@/api";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/**
 * Setzt den Status der Version `number`, optional mit Begründung. Auffrischen auch nach einem Fehler: Der Stand kann sich
 * geändert haben. Eine Entscheidung: Offline scheitert sie sofort, statt zu pausieren (`NEVER_PAUSE`).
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
