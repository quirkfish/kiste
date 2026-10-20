// Änderungen an Kandidaten-Sets: Markierungen (sofort sichtbar, ohne den Cache zu ändern) und Übernahme.
import { type CandidateMark, type components, unwrap } from "@kiste/api";
import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ASSETS_KEY, candidateSetQuery, client, refreshAfterJobs } from "@/api";
import { type PendingMark, withCandidates } from "@/lib/candidates";

/** Schlüssel der Markierungen eines Sets: Alle Anfragen dazu teilen ihn. */
const marksKey = (setId: string) => ["mark-candidates", setId] as const;

/** Was eine Markierung dem Server schickt: die IDs der Kandidaten und die neue Markierung. */
export type MarkInput = { ids: string[]; mark: CandidateMark };

/**
 * Markiert Kandidaten (`ids`: IDs der Kandidaten). Die Anfragen eines Sets laufen nacheinander (`scope`), damit zwei schnelle
 * Tasten in der Reihenfolge ankommen, in der sie gedrückt wurden. Was sofort zu sehen ist, steht nicht im Cache: Die
 * Ansicht legt die Markierungen, die noch unterwegs sind, über den bestätigten Stand (`usePendingMarks`). Lehnt der Server
 * eine ab, fällt sie dort heraus; es gibt nichts zurückzunehmen, und eine spätere Markierung auf demselben Kandidaten
 * bleibt darüber stehen. Der Cache bekommt die Antwort des Servers. Erst wenn die letzte Anfrage durch ist (auch mit Fehler),
 * lädt die Liste der Kandidaten neu und mit ihr die Zähler in der Liste der Sets: Früher liefe das Nachladen den wartenden
 * Anfragen davon.
 */
export function useMarkCandidates(setId: string) {
  const queryClient = useQueryClient();
  const { queryKey } = candidateSetQuery(setId);
  const mutationKey = marksKey(setId);
  return useMutation({
    mutationKey,
    scope: { id: `mark-candidates-${setId}` },
    mutationFn: async (input: MarkInput) =>
      unwrap(
        await client.api.PATCH("/candidate-sets/{id}/candidates", {
          params: { path: { id: setId } },
          body: input,
        }),
      ).items,
    // Eine laufende Anfrage der Liste käme mit dem Stand von vor dieser Markierung zurück.
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (items) =>
      queryClient.setQueryData(queryKey, (data) => data && withCandidates(data, items)),
    onSettled: () => {
      // Der Zähler zählt auch diese Anfrage (und die wartenden): Erst die letzte frischt auf.
      if (queryClient.isMutating({ mutationKey }) > 1) return;
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: [...ASSETS_KEY, "candidate-sets"] });
      // Markierungen entscheiden mit, ob ein Set im Eingang wartet.
      void queryClient.invalidateQueries({ queryKey: [...ASSETS_KEY, "inbox"] });
    },
  });
}

/** Das Argument einer Markierung, wie `useMutationState` es liefert (dort ist es `unknown`). */
const inputOf = (variables: unknown) => variables as MarkInput;

/**
 * Die Markierungen des Sets, die noch zum Server unterwegs sind (auch die, die hinter einer anderen warten), in der
 * Reihenfolge, in der sie gedrückt wurden. Die Ansicht legt sie mit `applyMarks` über die Kandidaten.
 */
export function usePendingMarks(setId: string): PendingMark[] {
  return useMutationState({
    filters: { mutationKey: marksKey(setId), status: "pending" },
    select: (mutation) => inputOf(mutation.state.variables),
  });
}

/** Eine Markierung, die der Server abgelehnt hat. */
export type MarkFailure = { id: number; error: Error; ids: string[] };

/**
 * Alle abgelehnten Markierungen des Sets seit dem Öffnen der Ansicht, nicht nur die letzte: Wer f, →, f drückt und dessen
 * erste Anfrage scheitert, soll es auch dann erfahren, wenn die zweite gelingt. `dismiss` blendet die bisherigen aus.
 */
export function useMarkFailures(setId: string) {
  // Fehlgeschlagene Anfragen bleiben im Cache; die einer früheren Ansicht desselben Sets gehören nicht hierher.
  const [openedAt] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<ReadonlySet<number>>(new Set());
  const all = useMutationState({
    filters: { mutationKey: marksKey(setId), status: "error" },
    select: (mutation): MarkFailure & { at: number } => ({
      id: mutation.mutationId,
      error: mutation.state.error as Error, // `status: "error"` heißt: Es gibt einen Fehler.
      ids: inputOf(mutation.state.variables).ids,
      at: mutation.state.submittedAt,
    }),
  });
  const failures = all.filter((failure) => failure.at >= openedAt && !dismissed.has(failure.id));
  return {
    failures,
    dismiss: () => setDismissed(new Set([...dismissed, ...failures.map((failure) => failure.id)])),
  };
}

/** Zieht Kandidaten in ein neues Asset oder als neue Versionen in ein bestehendes über. */
export function usePromote(setId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (body: components["schemas"]["CandidatesPromote"]) =>
      unwrap(
        await client.api.POST("/candidate-sets/{id}/promote", {
          params: { path: { id: setId } },
          body,
        }),
      ),
    // Auch nach einem Fehler (409): Dann hat jemand anderes schon übernommen, und die Kacheln sollen es zeigen.
    onSettled: () => refreshAfterJobs(queryClient),
  });
}
