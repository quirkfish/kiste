// Änderungen an Kommentaren. Jede Stelle, die etwas ändert, hat ihre eigene Mutation, damit der Fehler dort
// erscheint, wo die Person ihn erwartet; danach laden Kommentare, Asset, Liste und Suche neu.
import { unwrap } from "@kiste/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { client, refreshAfterComment } from "@/api";
import type { Anchor } from "@/lib/pins";

/** Auffrischen nach jedem Ausgang: Auch nach einem Fehler hat sich vielleicht etwas geändert (gelöscht, erledigt). */
function useRefresh() {
  const queryClient = useQueryClient();
  return () => refreshAfterComment(queryClient);
}

/**
 * Neuer Wurzelkommentar zu einer Version (`version`), auf Wunsch mit einem Ort in ihr (`anchor`, F-53), oder Antwort auf
 * einen Wurzelkommentar (`parentId`).
 */
export function useCreateComment(assetId: string) {
  return useMutation({
    mutationFn: async (input: {
      body: string;
      version?: number;
      parentId?: string;
      anchor?: Anchor;
    }) =>
      unwrap(
        await client.api.POST("/assets/{id}/comments", {
          params: { path: { id: assetId } },
          body: input,
        }),
      ),
    onSettled: useRefresh(),
  });
}

/** Text eines Kommentars ändern. */
export function useUpdateComment(id: string) {
  return useMutation({
    mutationFn: async (body: string) =>
      unwrap(
        await client.api.PATCH("/comments/{id}", { params: { path: { id } }, body: { body } }),
      ),
    onSettled: useRefresh(),
  });
}

/**
 * Kommentar löschen. `onDone` läuft gleich nach dem Erfolg: Beim Auffrischen verschwindet die Komponente, und
 * Rückrufe von `mutate` kämen dann nicht mehr an.
 */
export function useDeleteComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async () =>
      unwrap(await client.api.DELETE("/comments/{id}", { params: { path: { id } } })),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}

/** Wurzelkommentar erledigen, optional mit der Nummer der Version, die ihn behebt; `onDone` wie bei `useDeleteComment`. */
export function useResolveComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async (version?: number) =>
      unwrap(
        await client.api.POST("/comments/{id}/resolve", {
          params: { path: { id } },
          body: { version },
        }),
      ),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}

/** Erledigten Wurzelkommentar wieder öffnen; `onDone` wie bei `useDeleteComment`. */
export function useReopenComment(id: string, onDone?: () => void) {
  return useMutation({
    mutationFn: async () =>
      unwrap(await client.api.POST("/comments/{id}/reopen", { params: { path: { id } } })),
    onSuccess: () => onDone?.(),
    onSettled: useRefresh(),
  });
}
