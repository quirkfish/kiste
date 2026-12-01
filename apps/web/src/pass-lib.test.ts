import { expect, test } from "vitest";
import { stretchPath } from "@/components/pass/verdict-mark";
import type { HeldAction } from "@/lib/held-actions";
import {
  enterChoice,
  markOf,
  nextOpen,
  type PassMark,
  parsePassSearch,
  passOrder,
  passSummary,
  progressTally,
  progressTone,
  reconcileMarks,
  startIndex,
  verdictMarkKind,
} from "@/lib/pass";
import { castEntry } from "./test-cast";

// The pass (ADR 0025, section 4): order, position, next asset without a verdict, verdicts in the pass.

const RUN = {
  id: "set-boom",
  ref: "p/boom-run",
  name: "Boom, run",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("p", "Boom", { state: "new", type: "audio", currentRun: RUN });
const HISS = castEntry("p", "Hiss", { state: "new", type: "audio" });
const HERO = castEntry("p", "Hero", { state: "new", type: "image" });
const BANG = castEntry("p", "Bang", { state: "new", type: "audio" });

test("address: type and position; unknown values are dropped", () => {
  expect(parsePassSearch({ type: "audio", at: "boom" })).toEqual({ type: "audio", at: "boom" });
  expect(parsePassSearch({ type: "noise", at: "" })).toEqual({ type: undefined, at: undefined });
  expect(parsePassSearch({ at: 2024 })).toEqual({ type: undefined, at: "2024" });
});

test("order as in the „New“ list: groups by type alphabetically, within them the server's order", () => {
  const label = (type: string) => ({ audio: "Sound", image: "Image" })[type] ?? type;
  expect(passOrder([BOOM, HERO, HISS], label).map((e) => e.name)).toEqual(["Hero", "Boom", "Hiss"]);
});

test("position: the slug from ?at=, otherwise (unknown, no longer new) the first", () => {
  const list = [BOOM, HISS, BANG];
  expect(startIndex(list, "hiss")).toBe(1);
  expect(startIndex(list, "gone")).toBe(0);
  expect(startIndex(list, undefined)).toBe(0);
});

const mark = (fields: Partial<PassMark> = {}): PassMark => ({
  verdict: "confirmed",
  state: "held",
  ...fields,
});

test("next asset without a verdict: after the current one, then from the start; a failed verdict does not count; none when nothing is open", () => {
  const list = [BOOM, HISS, BANG];
  const marks = new Map([[HISS.assetId, mark()]]);
  expect(nextOpen(list, marks, 0)).toBe(2);
  expect(nextOpen(list, new Map([[BANG.assetId, mark()]]), 1)).toBe(0);
  expect(nextOpen(list, new Map([[HISS.assetId, mark({ state: "failed" })]]), 0)).toBe(1);
  const all = new Map(list.map((e) => [e.assetId, mark({ state: "done" })]));
  expect(nextOpen(list, all, 2)).toBeUndefined();
});

const action = (fields: Partial<HeldAction>): HeldAction => ({
  id: 1,
  kind: "pass",
  target: { kind: "project", slug: "p", name: "P" },
  body: {},
  key: "k",
  from: "/",
  state: "held",
  ...fields,
});

test("verdict from the held action: Looks good and Approve confirm, Take repicks, None fits and Reject", () => {
  expect(markOf(action({ id: 4, kind: "pass", number: 1 }))).toEqual({
    verdict: "confirmed",
    actionId: 4,
    state: "held",
  });
  expect(markOf(action({ kind: "approve" })).verdict).toBe("confirmed");
  expect(markOf(action({ kind: "take", number: 2 }))).toMatchObject({
    verdict: "repicked",
    number: 2,
  });
  expect(markOf(action({ kind: "none" })).verdict).toBe("none");
  expect(markOf(action({ kind: "reject" })).verdict).toBe("none");
});

test("reconciling with the store: follows the state; Undo (gone while waiting) withdraws the verdict, a delivered one stays after its notice", () => {
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ actionId: 1 })],
    [HISS.assetId, mark({ actionId: 2, state: "sending" })],
    [BANG.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  const same = reconcileMarks(marks, [action({ id: 1 }), action({ id: 2, state: "sending" })]);
  expect(same).toBe(marks);

  const undone = reconcileMarks(marks, [action({ id: 2, state: "done" })]);
  expect([...undone.keys()]).toEqual([HISS.assetId, BANG.assetId]);
  expect(undone.get(HISS.assetId)?.state).toBe("done");

  // The notice of the delivered one is gone: the verdict stays.
  expect(reconcileMarks(undone, []).get(HISS.assetId)?.state).toBe("done");
  // A failed one whose notice is closed is no longer a verdict.
  const failed = reconcileMarks(marks, [action({ id: 1, state: "failed" })]);
  expect(failed.get(BOOM.assetId)?.state).toBe("failed");
  expect(reconcileMarks(failed, []).has(BOOM.assetId)).toBe(false);
});

test("Enter: without a choice or with the run's pick „Looks good“, with another candidate „Take #n“, without a run always „Looks good“", () => {
  const all = () => true;
  expect(enterChoice(BOOM, undefined, all)).toEqual({ kind: "pass" });
  expect(enterChoice(BOOM, 1, all)).toEqual({ kind: "pass" });
  expect(enterChoice(BOOM, 2, all)).toEqual({ kind: "take", number: 2 });
  expect(enterChoice(BOOM, 2, () => false)).toEqual({ kind: "pass" });
  expect(enterChoice(HISS, 2, all)).toEqual({ kind: "pass" });
});

test("summary: confirmed, repicked, none fits, commented; everything except confirmed goes to the agent", () => {
  const list = [BOOM, HISS, BANG, HERO];
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ verdict: "repicked", number: 2, state: "done" })],
    [HISS.assetId, mark({ state: "done" })],
    [BANG.assetId, mark({ verdict: "none", state: "sending" })],
    [HERO.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  const summary = passSummary(list, marks);
  expect(summary.counts).toEqual({ confirmed: 1, repicked: 1, none: 1, commented: 1 });
  expect(summary.toAgent.map(({ entry, mark }) => [entry.name, mark.verdict])).toEqual([
    ["Boom", "repicked"],
    ["Bang", "none"],
    ["Hero", "commented"],
  ]);
});

test("progress: the tone per asset and the tally, only parts above 0, „open“ always", () => {
  const list = [BOOM, HISS, BANG, HERO];
  expect(progressTally(list, new Map())).toEqual([{ tone: "open", count: 4 }]);
  const marks = new Map<string, PassMark>([
    [BOOM.assetId, mark({ verdict: "repicked", number: 2, state: "done" })],
    [HISS.assetId, mark({ state: "sending" })],
    [BANG.assetId, mark({ verdict: "none", state: "failed" })],
  ]);
  expect(list.map((entry) => progressTone(marks.get(entry.assetId)))).toEqual([
    "repicked",
    "confirmed",
    "open",
    "open",
  ]);
  expect(progressTally(list, marks)).toEqual([
    { tone: "confirmed", count: 1 },
    { tone: "repicked", count: 1 },
    { tone: "open", count: 2 },
  ]);
  const all = new Map<string, PassMark>([
    ...marks,
    [BANG.assetId, mark({ verdict: "none", state: "held" })],
    [HERO.assetId, mark({ verdict: "commented", state: "done" })],
  ]);
  expect(progressTally(list, all).map((part) => [part.tone, part.count])).toEqual([
    ["confirmed", 1],
    ["repicked", 1],
    ["none", 1],
    ["commented", 1],
    ["open", 0],
  ]);
});

test("mark: ring for Looks good and Take, cross for None fits, none for comment, failed and open", () => {
  expect(verdictMarkKind(mark({ state: "held" }))).toBe("ring");
  expect(verdictMarkKind(mark({ verdict: "repicked", number: 2, state: "done" }))).toBe("ring");
  expect(verdictMarkKind(mark({ verdict: "none", state: "sending" }))).toBe("cross");
  expect(verdictMarkKind(mark({ verdict: "commented", state: "done" }))).toBeUndefined();
  expect(verdictMarkKind(mark({ verdict: "none", state: "failed" }))).toBeUndefined();
  expect(verdictMarkKind(undefined)).toBeUndefined();
});

test("mark: the strokes are stretched to the stage size, x and y separately", () => {
  expect(stretchPath("M20 14 184 106", 400, 240)).toBe("M40 28 368 212");
  expect(stretchPath("M100 10c4 34 50-4 2 2", 200, 60)).toBe("M100 5c4 17 50-2 2 1");
});
