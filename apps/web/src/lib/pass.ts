// The pass (ADR 0025, section 4): a project's new assets one after another, with verdicts by keyboard. What can be tested
// without React lives here: URL, order, position, the next asset without a verdict and the pass's verdicts. The
// rendering lives in `components/pass/`.
//
// The pass works on a snapshot of the new entries taken when it opens: order and "3 of 8" stay put even when judged
// entries leave the server's list. Reloading (with `?at=`) takes a new snapshot.
import { ASSET_TYPES, type AssetType } from "@kiste/core";
import type { TFunction } from "i18next";
import { type CastEntry, castGroups } from "@/lib/cast";
import type { HeldAction } from "@/lib/held-actions";

/**
 * Timings of the pass. `verdictKeyDelayMs`: for this long after an asset appears its verdict keys (Enter, `X`, `C`) do
 * not work yet; otherwise two quick Enters would judge the next asset unseen (ADR 0025, addendum). `markDrawMs`: for
 * this long a verdict with a marker stroke stays on its asset while the stroke is drawn (0.4 s, `index.css`), then the
 * pass moves on and the stroke leaves with the asset; above the next one it would look like that asset's verdict.
 * Mutable only for tests that judge without waiting.
 */
export const PASS_TIMING = { verdictKeyDelayMs: 300, markDrawMs: 400 };

export type PassSearch = {
  /** Only this type (like the list's filter). */
  type?: AssetType;
  /** Slug of the asset the pass is at. */
  at?: string;
};

/** Text from the URL; numbers too, because the router reads `?at=2024` as a number. */
function text(value: unknown) {
  const s = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return s || undefined;
}

/** The pass's URL; unknown values are dropped. Every key is present in the result (see `parseCastSearch`). */
export function parsePassSearch(raw: Record<string, unknown>): PassSearch {
  return { type: ASSET_TYPES.find((type) => type === raw.type), at: text(raw.at) };
}

/**
 * The order as in the project page's "New" list: groups by type, alphabetical by their displayed name (`label`), within
 * them the server's order.
 */
export const passOrder = (entries: readonly CastEntry[], label: (type: string) => string) =>
  castGroups(entries, "new", label).flatMap((group) => group.entries);

/** The position for `?at=`: the asset with this slug, otherwise (unknown or no longer new) the first. */
export function startIndex(entries: readonly CastEntry[], at: string | undefined): number {
  const index = entries.findIndex((entry) => entry.slug === at);
  return index < 0 ? 0 : index;
}

/**
 * A verdict in the pass: `confirmed` (Fits), `repicked` (Take, with `number`), `none` (None fits) or `commented`. The
 * first three go through the hold store (`actionId`), and `state` follows the action's; a comment has arrived right away.
 */
export type PassMark = {
  verdict: "confirmed" | "repicked" | "none" | "commented";
  number?: number;
  actionId?: number;
  state: HeldAction["state"];
};

export type PassMarks = ReadonlyMap<string, PassMark>;

/** The sentence for a verdict of the pass ("Picked: #2"). */
export const markLabel = (t: TFunction, mark: PassMark) =>
  t(`pass.verdict.${mark.verdict}`, { number: mark.number });

/** Does the asset have a verdict? A failed one does not count (the notice offers "Try again"). */
export const isJudged = (mark: PassMark | undefined) =>
  mark !== undefined && mark.state !== "failed";

/** The verdict for an action just held (`useVerdicts`). */
export function markOf(action: Pick<HeldAction, "id" | "kind" | "number" | "state">): PassMark {
  const verdict =
    action.kind === "take"
      ? "repicked"
      : action.kind === "none" || action.kind === "reject"
        ? "none"
        : "confirmed";
  return {
    verdict,
    ...(verdict === "repicked" ? { number: action.number } : {}),
    actionId: action.id,
    state: action.state,
  };
}

/**
 * Syncs the verdicts with the hold store: they follow the state of their action. If the action is missing and was last
 * waiting (Undo) or failed (the notice is closed), the verdict is gone; an arrived one disappears after its notice, the
 * verdict stays. Without a change the same map comes back.
 */
export function reconcileMarks(marks: PassMarks, actions: readonly HeldAction[]): PassMarks {
  let next: Map<string, PassMark> | undefined;
  for (const [assetId, mark] of marks) {
    if (mark.actionId === undefined) continue;
    const action = actions.find((a) => a.id === mark.actionId);
    if (action ? action.state === mark.state : mark.state === "sending" || mark.state === "done") {
      continue;
    }
    next ??= new Map(marks);
    if (action) next.set(assetId, { ...mark, state: action.state });
    else next.delete(assetId);
  }
  return next ?? marks;
}

/**
 * The next asset without a verdict after `from`, then from the start; `undefined` if all have a verdict (then the summary
 * follows).
 */
export function nextOpen(
  entries: readonly CastEntry[],
  marks: PassMarks,
  from: number,
): number | undefined {
  for (let step = 1; step <= entries.length; step++) {
    const index = (from + step) % entries.length;
    const entry = entries[index];
    if (entry && !isJudged(marks.get(entry.assetId))) return index;
  }
  return undefined;
}

/**
 * What Enter does: "Fits" without a chosen candidate, with the pick of the current version's run, or without a run; with
 * another candidate that can be taken (`takeable`, see `canTake`), "Take #n".
 */
export function enterChoice(
  entry: CastEntry,
  selected: number | undefined,
  takeable: (number: number) => boolean,
): { kind: "pass" } | { kind: "take"; number: number } {
  const run = entry.currentRun;
  if (!run || selected === undefined || selected === run.pick || !takeable(selected)) {
    return { kind: "pass" };
  }
  return { kind: "take", number: selected };
}

/**
 * At the end: how many verdicts of which kind, what of it goes to the agent (everything except "confirmed"), in order, and
 * how many assets were left without a verdict (`unjudged`).
 */
export function passSummary(entries: readonly CastEntry[], marks: PassMarks) {
  const counts = { confirmed: 0, repicked: 0, none: 0, commented: 0 };
  const toAgent: { entry: CastEntry; mark: PassMark }[] = [];
  let unjudged = 0;
  for (const entry of entries) {
    const mark = marks.get(entry.assetId);
    if (!mark || !isJudged(mark)) {
      unjudged += 1;
      continue;
    }
    counts[mark.verdict] += 1;
    if (mark.verdict !== "confirmed") toAgent.push({ entry, mark });
  }
  return { counts, toAgent, judged: entries.length - unjudged, unjudged };
}

/** An asset's tone in the progress: its verdict; without a verdict (or failed) `open`. */
export type ProgressTone = PassMark["verdict"] | "open";

export const progressTone = (mark: PassMark | undefined): ProgressTone =>
  mark && isJudged(mark) ? mark.verdict : "open";

/**
 * The counter below the progress ("27 confirmed · 1 repicked · 4 rejected · 8 commented · 240 open"): the verdicts in
 * this order, only with a count above 0, "open" always.
 */
export function progressTally(
  entries: readonly CastEntry[],
  marks: PassMarks,
): { tone: ProgressTone; count: number }[] {
  const { counts, unjudged } = passSummary(entries, marks);
  return [
    ...(["confirmed", "repicked", "none", "commented"] as const)
      .map((tone) => ({ tone, count: counts[tone] }))
      .filter((part) => part.count > 0),
    { tone: "open", count: unjudged },
  ];
}

/**
 * A verdict's marker stroke on the stage (ADR 0029, section 5): the ring for "Fits" and "Take", the cross for "None
 * fits"; a comment, a failed verdict and none carry none.
 */
export function verdictMarkKind(mark: PassMark | undefined): "ring" | "cross" | undefined {
  if (!mark || !isJudged(mark)) return undefined;
  if (mark.verdict === "none") return "cross";
  return mark.verdict === "commented" ? undefined : "ring";
}
