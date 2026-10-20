// „Übernehmen & verbessern“ in der Oberfläche (ADR 0014): `runImprove` mit den Aufrufen der API und dem Stand, der einen
// neuen Anlauf trägt. Die Übernahme geht mit `Idempotency-Key` (`usePromote`), die Kommentare ohne; der Nachsehen vor einem
// Wiederholen liest die Kommentare des neuen Assets frisch.
import { type Asset, type CandidatesPromote, unwrap } from "@kiste/api";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { client, commentsQuery, refreshAfterComment } from "@/api";
import { usePromote } from "@/components/sets/use-candidates";
import { type ImproveState, type Point, runImprove } from "@/lib/improve";

export function useImprove(set: Asset) {
  const queryClient = useQueryClient();
  const promote = usePromote(set.id);
  const [state, setState] = useState<ImproveState>();
  const [running, setRunning] = useState(false);
  // Der Stand des letzten Anlaufs, den der nächste fortsetzt (der React-Zustand käme erst nach dem Rendern).
  const last = useRef<ImproveState>(undefined);

  /**
   * Übernimmt (`body`) und schickt die Punkte als Kommentare an die neue Version; ein zweiter Aufruf mit demselben Stand
   * setzt fort und wiederholt nur, was fehlt. Liefert den neuen Stand.
   */
  async function run(body: CandidatesPromote, points: readonly Point[]) {
    setRunning(true);
    try {
      return await runImprove(
        {
          promote: () => promote.mutateAsync(body),
          createComment: async (assetId, input) =>
            unwrap(
              await client.api.POST("/assets/{id}/comments", {
                params: { path: { id: assetId } },
                body: input,
              }),
            ),
          listComments: (assetId) =>
            queryClient.fetchQuery({ ...commentsQuery(assetId), staleTime: 0 }),
        },
        points,
        last.current,
        (next) => {
          last.current = next;
          setState(next);
        },
      );
    } finally {
      setRunning(false);
      void refreshAfterComment(queryClient);
    }
  }

  return { state, running, run };
}
export type Improve = ReturnType<typeof useImprove>;
