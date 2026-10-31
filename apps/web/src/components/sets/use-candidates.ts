// Änderungen an Kandidaten-Sets: Markierungen (sofort sichtbar, ohne den Cache zu ändern), Übernahme und der Ausgang eines
// Laufs.
import { type CandidateMark, type components, unwrap } from "@kiste/api";
import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { ASSETS_KEY, candidateSetQuery, client, inboxQuery, refreshAfterJobs } from "@/api";
import { type PendingMark, withCandidates } from "@/lib/candidates";
import { createKeyring } from "@/lib/idempotency";
import { nextOpenSet } from "@/lib/inbox";
import { NEVER_PAUSE } from "@/lib/mutation-mode";

/**
 * Nach einer Entscheidung weiter: zum nächsten Set, das auf ein Urteil wartet, sonst in den Eingang.
 * ponytail: Nur die erste Seite des Eingangs zählt; steht das nächste Set weiter hinten, geht es in den Eingang, und dort
 * steht es auch.
 */
export function useGoToNextSet(set: { id: string; projectSlug: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async () => {
    const entries = await queryClient
      .fetchInfiniteQuery(inboxQuery("me"))
      .then((inbox) => inbox.pages.flatMap((page) => page.items))
      .catch(() => []);
    const next = nextOpenSet(entries, set);
    await (next
      ? router.navigate({
          to: "/p/$project/sets/$set",
          params: { project: next.projectSlug, set: next.slug },
          search: { c: undefined, mark: undefined, size: undefined },
        })
      : router.navigate({ to: "/", search: {} }));
  };
}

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

/**
 * Zieht Kandidaten in ein neues Asset oder als neue Versionen in ein bestehendes über. Jeder Anlauf trägt einen
 * `Idempotency-Key` (ADR 0011), bei einer Wiederholung mit demselben Inhalt denselben: Ging die Antwort verloren, legt der
 * zweite Anlauf nichts doppelt an, sondern bekommt die gespeicherte Antwort. Eine Entscheidung: Offline scheitert sie
 * sofort, statt zu pausieren (`NEVER_PAUSE`).
 */
export function usePromote(setId: string) {
  const queryClient = useQueryClient();
  const [keys] = useState(createKeyring);
  return useMutation({
    ...NEVER_PAUSE,
    mutationFn: async (body: components["schemas"]["CandidatesPromote"]) =>
      unwrap(
        await client.api.POST("/candidate-sets/{id}/promote", {
          params: { path: { id: setId }, header: { "idempotency-key": keys.keyFor(body) } },
          body,
        }),
      ),
    onSuccess: () => keys.done(),
    // Auch nach einem Fehler (409): Dann hat jemand anderes schon übernommen, und die Kacheln sollen es zeigen.
    onSettled: () => refreshAfterJobs(queryClient),
  });
}

/** Was der Ausgang eines Laufs dem Server schickt (F-25): Art, Gründe aus der festen Liste, Notiz und `rejectAll`. */
export type OutcomeInput = components["schemas"]["SetOutcomeInput"];

/**
 * Hält den Ausgang des Laufs fest (ADR 0014): „Neuer Lauf“ (`refine`, die Favoriten sind die Richtung) oder „Keiner passt“
 * (`none`); mit `rejectAll` verwirft der Server in derselben Anfrage die offenen Kandidaten. Ein vorhandener Ausgang wird
 * ersetzt. Wie die Übernahme mit `Idempotency-Key` und ohne Pausieren offline; danach laden Set, Listen und Eingang neu.
 */
export function useSetOutcome(setId: string) {
  const queryClient = useQueryClient();
  const [keys] = useState(createKeyring);
  return useMutation({
    ...NEVER_PAUSE,
    mutationFn: async (body: OutcomeInput) =>
      unwrap(
        await client.api.PUT("/candidate-sets/{id}/outcome", {
          params: { path: { id: setId }, header: { "idempotency-key": keys.keyFor(body) } },
          body,
        }),
      ),
    onSuccess: () => keys.done(),
    onSettled: () => refreshAfterJobs(queryClient),
  });
}

/**
 * Nimmt den Ausgang zurück: Der Punkt entfällt auch im Feedback des Agenten; Markierungen von `rejectAll` bleiben. Wie das
 * Festhalten ohne Pausieren offline.
 */
export function useRevokeOutcome(setId: string) {
  const queryClient = useQueryClient();
  const [keys] = useState(createKeyring);
  return useMutation({
    ...NEVER_PAUSE,
    mutationFn: async () =>
      unwrap(
        await client.api.DELETE("/candidate-sets/{id}/outcome", {
          params: { path: { id: setId }, header: { "idempotency-key": keys.keyFor(null) } },
        }),
      ),
    onSuccess: () => keys.done(),
    onSettled: () => refreshAfterJobs(queryClient),
  });
}
