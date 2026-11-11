// Der eine Speicher der zurückgehaltenen Aktionen an Kandidaten-Sets für die ganze App (`lib/held-actions.ts`): Die
// Ansicht, die gehandelt hat, ist beim Senden oft schon weg (im Eingang rückt der nächste Eintrag nach). Gesendet wird mit dem Client der
// App, immer mit `keepalive`: Die Anfrage läuft auch dann zu Ende, wenn die Seite gerade geht, ob `flush` sie beim
// Verlassen losschickte oder die Frist kurz davor.
import { type CandidatesPromote, type SetDecisionInput, unwrap } from "@kiste/api";
import { useSyncExternalStore } from "react";
import { client } from "@/api";
import { awaitsBuild } from "@/lib/candidates";
import {
  createHeldStore,
  type HeldAction,
  type HeldInput,
  type HeldResult,
} from "@/lib/held-actions";

/** `projekt/asset` als Slugs. */
function slugsOf(ref: string) {
  const [projectSlug = "", slug = ""] = ref.split("/");
  return { projectSlug, slug };
}

async function send(action: HeldAction): Promise<HeldResult | undefined> {
  const params = { path: { id: action.set.id }, header: { "idempotency-key": action.key } };
  const keepalive = true;
  if (action.kind === "keep") {
    const { asset } = unwrap(
      await client.api.POST("/candidate-sets/{id}/promote", {
        params,
        body: action.body as CandidatesPromote,
        keepalive,
      }),
    );
    return { projectSlug: asset.projectSlug, slug: asset.slug };
  }
  const set = unwrap(
    await client.api.PUT("/candidate-sets/{id}/decision", {
      params,
      body: action.body as SetDecisionInput,
      keepalive,
    }),
  );
  // Rohmaterial-Set (ADR 0021): Eine nicht gebaute Wahl ändert am Ziel nichts, der Agent baut sie erst.
  if (awaitsBuild(set)) return { unbuilt: true };
  return set.target
    ? { ...slugsOf(set.target.ref), version: set.target.version ?? undefined }
    : undefined;
}

export const heldActions = createHeldStore({ send });

/** Die zurückgehaltenen, laufenden, gescheiterten und eben angekommenen Aktionen, älteste zuerst. */
export const useHeldActions = () =>
  useSyncExternalStore(heldActions.subscribe, heldActions.getSnapshot);

/** Hält eine Aktion zurück (siehe `createHeldStore`). */
export const holdAction = (input: HeldInput) => heldActions.hold(input);
