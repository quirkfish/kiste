// The single app-wide store of held actions (candidate sets, a version's status, "mark all seen"; `lib/held-actions.ts`):
// the view that acted is often gone by the time of sending (the page was left). Sending uses the app's client, always
// with `keepalive`: the request completes even while the page is going away, whether `flush` sent it on leaving or the
// timer fired just before.
import {
  type CandidatesPromote,
  type components,
  type SetDecisionInput,
  unwrap,
} from "@quirkfish/kiste-api";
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

/** `project/asset` as slugs. */
function slugsOf(ref: string) {
  const [projectSlug = "", slug = ""] = ref.split("/");
  return { projectSlug, slug };
}

/** An action on a set: "+ Keep" or a decision. */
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
  // Raw set (ADR 0021): an unbuilt pick changes nothing on the target; the agent builds it first.
  if (awaitsBuild(set)) return { unbuilt: true };
  return set.target
    ? { ...slugsOf(set.target.ref), version: set.target.version ?? undefined }
    : undefined;
}

/** "Mark all seen" (ADR 0025): one timestamp per person and project, safe to repeat; no `Idempotency-Key`. */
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
 * Approve or reject exactly the version `target.version` (ADR 0025: "Looks good" and "None fits" without a run). The
 * same status is a safe repeat on the server; the route does not support an `Idempotency-Key`.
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

/** Where an action goes depends on its target; a new kind of target must get an answer here. */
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

/** The held, running, failed and just-arrived actions, oldest first. */
export const useHeldActions = () =>
  useSyncExternalStore(heldActions.subscribe, heldActions.getSnapshot);

/** Holds an action back (see `createHeldStore`). */
export const holdAction = (input: HeldInput) => heldActions.hold(input);
