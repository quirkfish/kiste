// Der eine Speicher der zurückgehaltenen Aktionen (Kandidaten-Sets, Status einer Version, „Alles gesehen“) für die ganze App (`lib/held-actions.ts`): Die
// Ansicht, die gehandelt hat, ist beim Senden oft schon weg (im Eingang rückt der nächste Eintrag nach). Gesendet wird mit dem Client der
// App, immer mit `keepalive`: Die Anfrage läuft auch dann zu Ende, wenn die Seite gerade geht, ob `flush` sie beim
// Verlassen losschickte oder die Frist kurz davor.
import { type CandidatesPromote, type components, type SetDecisionInput, unwrap } from "@kiste/api";
import { useSyncExternalStore } from "react";
import { client } from "@/api";
import { awaitsBuild } from "@/lib/candidates";
import {
  createHeldStore,
  type HeldAction,
  type HeldAsset,
  type HeldInput,
  type HeldResult,
  unknownTarget,
} from "@/lib/held-actions";

/** `projekt/asset` als Slugs. */
function slugsOf(ref: string) {
  const [projectSlug = "", slug = ""] = ref.split("/");
  return { projectSlug, slug };
}

/** Eine Aktion an einem Set: „+ Behalten“ oder eine Entscheidung. */
async function sendSet(action: HeldAction, setId: string): Promise<HeldResult | undefined> {
  const params = { path: { id: setId }, header: { "idempotency-key": action.key } };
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

/** „Alles gesehen“ (ADR 0025): ein Zeitpunkt je Mensch und Projekt, der Wiederholen verträgt; kein `Idempotency-Key`. */
async function sendSeen(action: HeldAction, project: string): Promise<undefined> {
  unwrap(
    await client.api.PUT("/projects/{project}/seen", {
      params: { path: { project } },
      body: action.body as components["schemas"]["CastSeenBody"],
      keepalive: true,
    }),
  );
}

/**
 * Freigeben oder Verwerfen genau der Version `target.version` (ADR 0025: „Passt“ und „Keiner passt“ ohne Lauf). Gleicher
 * Status ist am Server ein sicheres Wiederholen; einen `Idempotency-Key` kennt die Route nicht.
 */
async function sendStatus(action: HeldAction, target: HeldAsset): Promise<HeldResult> {
  unwrap(
    await client.api.POST("/assets/{id}/versions/{n}/status", {
      params: { path: { id: target.id, n: target.version } },
      body: action.body as components["schemas"]["StatusUpdate"],
      keepalive: true,
    }),
  );
  return { projectSlug: target.projectSlug, slug: target.slug, version: target.version };
}

/** Wohin eine Aktion geht, richtet sich nach ihrem Ziel; eine neue Art Ziel muss hier eine Antwort bekommen. */
function send(action: HeldAction): Promise<HeldResult | undefined> {
  const { target } = action;
  switch (target.kind) {
    case "set":
      return sendSet(action, target.id);
    case "asset":
      return sendStatus(action, target);
    case "project":
      return sendSeen(action, target.slug);
    default:
      return unknownTarget(target);
  }
}

export const heldActions = createHeldStore({ send });

/** Die zurückgehaltenen, laufenden, gescheiterten und eben angekommenen Aktionen, älteste zuerst. */
export const useHeldActions = () =>
  useSyncExternalStore(heldActions.subscribe, heldActions.getSnapshot);

/** Hält eine Aktion zurück (siehe `createHeldStore`). */
export const holdAction = (input: HeldInput) => heldActions.hold(input);
