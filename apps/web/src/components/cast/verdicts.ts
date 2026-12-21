// The cast verdicts (ADR 0025, section 3): Fits, Take, None fits (Comment is an ordinary comment, see
// `CommentDialog`). This file only defines which request a verdict sends for an entry and where it is offered; the
// row buttons (`verdict-actions.tsx`) and the pass (keyboard) call the same functions.
//
// All verdicts go through the held-actions store (`lib/held-actions.ts`): 5 s, "Undo", sending when leaving the page.
// `verdictOn` names the asset being judged: verdicts on the same asset replace each other while they are pending, even
// if one goes to the run and one to the version; and as long as a judging verdict has not failed, the asset is no
// longer in "New" (`judgedAssetIds`). After each attempt `HeldNotices` reloads the cast. If the server answers "Fits"
// with 409 `version_changed` (raw set: the agent has since assigned another version to the candidate), nothing is
// written (likewise for "None fits" when the agent has moved the pick); the notice says so
// (`sets.held.errors.version_changed`), offers no "Try again" (`isVersionChanged` in `lib/errors.ts`), and the
// reloaded list shows the version that is now at stake.
import type { SetDecisionInput } from "@quirkfish/kiste-api";
import { useRouter } from "@tanstack/react-router";
import { holdAction } from "@/components/sets/held";
import type { NoneInput } from "@/components/sets/none-dialog";
import type { CastEntry, CastRun } from "@/lib/cast";
import type { HeldAction, HeldInput, HeldTarget } from "@/lib/held-actions";

/** `project/slug` as parts. */
function refParts(ref: string) {
  const [projectSlug = "", slug = ""] = ref.split("/");
  return { projectSlug, slug };
}

/** The run as the target of a decision. */
const runTarget = (run: Pick<CastRun, "id" | "ref" | "name">): HeldTarget => ({
  kind: "set",
  id: run.id,
  ...refParts(run.ref),
  name: run.name,
});

/** The asset's displayed (current) version as the target of a status change; none without a current version. */
function versionTarget(entry: CastEntry): HeldTarget | undefined {
  if (entry.kind !== "asset" || entry.currentVersion === null) return undefined;
  return {
    kind: "asset",
    id: entry.assetId,
    projectSlug: refParts(entry.ref).projectSlug,
    slug: entry.slug,
    name: entry.name,
    version: entry.currentVersion,
  };
}

/** The run an asset entry decides on: that of the current version (`currentRun`). */
const runOf = (entry: CastEntry) => (entry.kind === "asset" ? entry.currentRun : null);

/** A verdict on the entry's asset that judges its current version. */
const judging = (entry: CastEntry) => ({ assetId: entry.assetId, judges: true });

/**
 * **Fits:** if the current version's run has no decision yet or "None fits", it gets `picked` for the displayed pick,
 * with the displayed version number (only then does the decision release a raw set; if the agent has since assigned
 * another version, the server answers 409 `version_changed`). `picked` replaces `none`, so no "None fits" that the
 * human took back stays open for the agent (ADR 0025, addendum). Otherwise the displayed version is approved, exactly
 * this number: a version the agent uploaded after loading stays unseen as it is.
 */
export function passInput(entry: CastEntry, from: string): HeldInput | undefined {
  const target = versionTarget(entry);
  if (target?.kind !== "asset") return undefined;
  const run = runOf(entry);
  // `run.pick` and `target.version` always match at load time: `currentRun` is by definition the run whose pick in the
  // target IS the current version (`runsOf` in `packages/core/src/db/cast.ts`). So 409 `version_changed` only happens
  // when the agent changed something after loading, and that is exactly what the notice says.
  if (run && run.decision !== "picked" && run.pick !== null) {
    const body: SetDecisionInput = {
      kind: "picked",
      number: run.pick,
      makeCurrent: false,
      version: target.version,
    };
    return {
      kind: "pass",
      target: runTarget(run),
      number: run.pick,
      body,
      from,
      verdictOn: judging(entry),
    };
  }
  return { kind: "approve", target, body: { status: "approved" }, from, verdictOn: judging(entry) };
}

/**
 * **Take #n:** `picked` with `makeCurrent`, without `version`: the human has seen the candidate, not the built version.
 * On the asset from the current version's run, on a waiting set without a target from its candidates. In a raw set
 * this does not release; the row stays unjudged (`judges: false`), but like every verdict it replaces a pending one on
 * the same asset. A set without a target is not a cast asset: there only a decision on the same set replaces it.
 * Without a run `undefined`.
 */
export function takeInput(entry: CastEntry, number: number, from: string): HeldInput | undefined {
  const body: SetDecisionInput = { kind: "picked", number, makeCurrent: true };
  if (entry.kind === "candidate_set") {
    return {
      kind: "take",
      target: runTarget({ id: entry.assetId, ref: entry.ref, name: entry.name }),
      number,
      body,
      from,
    };
  }
  const run = entry.currentRun;
  if (!run) return undefined;
  return {
    kind: "take",
    target: runTarget(run),
    number,
    body,
    from,
    verdictOn: { assetId: entry.assetId, judges: !run.raw },
  };
}

/**
 * **None fits** with a run: the decision `none` with reasons and note (rejects the pick's version), with the displayed
 * version number as for "Fits": if the agent has since moved the pick, the server answers 409 `version_changed`, and
 * nothing the human has not seen is rejected (ADR 0025, addendum).
 */
export function noneInput(entry: CastEntry, input: NoneInput, from: string): HeldInput | undefined {
  const run = runOf(entry);
  const target = versionTarget(entry);
  if (!run || target?.kind !== "asset") return undefined;
  const body: SetDecisionInput = { kind: "none", ...input, version: target.version };
  return { kind: "none", target: runTarget(run), body, from, verdictOn: judging(entry) };
}

/** **None fits** without a run: the displayed version is rejected; the reason may be missing. */
export function rejectInput(
  entry: CastEntry,
  reason: string | undefined,
  from: string,
): HeldInput | undefined {
  const target = versionTarget(entry);
  if (!target) return undefined;
  return {
    kind: "reject",
    target,
    body: reason === undefined ? { status: "rejected" } : { status: "rejected", reason },
    from,
    verdictOn: judging(entry),
  };
}

/**
 * Where an entry's verdicts go: `row` on the row ("New" and a reported fix), `details` in the expanded part (any other
 * state), `none` nowhere. An asset waiting for a pick among candidates without a favorite keeps its way to the question
 * (set page) and only gets "Take" on the candidates; likewise a set without a target. "Take" is always on the
 * candidates in the expanded part.
 */
export function verdictPlace(entry: CastEntry): "row" | "details" | "none" {
  if (entry.kind !== "asset" || entry.currentVersion === null) return "none";
  if (entry.state === "new") return "row";
  if (entry.state === "waiting") {
    if (entry.reasons.includes("fix_reported")) return "row";
    if (entry.reasons.includes("candidates")) return "none";
  }
  return "details";
}

/** The assets on which a judging verdict is currently in flight (held back, sent or just arrived). */
export const judgedAssetIds = (actions: readonly HeldAction[]): ReadonlySet<string> =>
  new Set(
    actions.flatMap((a) =>
      a.verdictOn?.judges && a.state !== "failed" ? [a.verdictOn.assetId] : [],
    ),
  );

/**
 * The latest verdict on an asset that is currently pending or in flight (the row shows it while it can still be
 * changed or undone); otherwise `undefined`. At most one is pending, because verdicts on the same asset replace each
 * other.
 */
export const pendingVerdict = (actions: readonly HeldAction[], assetId: string) =>
  actions.findLast(
    (a) => a.verdictOn?.assetId === assetId && (a.state === "held" || a.state === "sending"),
  );

/**
 * The verdicts, bound to the held-actions store and the current URL ("Undo" leads back there). Each function returns
 * the held-back action, `undefined` if the entry does not support the verdict. `fromOf` names a URL per entry instead
 * of the current one (the pass: this asset's position, `?at=`).
 */
export function useVerdicts(fromOf?: (entry: CastEntry) => string) {
  const router = useRouter();
  const from = (entry: CastEntry) => fromOf?.(entry) ?? router.state.location.href;
  const hold = (input: HeldInput | undefined) => (input ? holdAction(input) : undefined);
  return {
    pass: (entry: CastEntry) => hold(passInput(entry, from(entry))),
    take: (entry: CastEntry, number: number) => hold(takeInput(entry, number, from(entry))),
    none: (entry: CastEntry, input: NoneInput) => hold(noneInput(entry, input, from(entry))),
    reject: (entry: CastEntry, reason: string | undefined) =>
      hold(rejectInput(entry, reason, from(entry))),
  };
}

export type Verdicts = ReturnType<typeof useVerdicts>;
