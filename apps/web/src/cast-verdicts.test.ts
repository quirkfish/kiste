// Verdicts on a cast row (ADR 0025, section 3): which request a verdict sends for an entry, where the
// buttons are and which rows stop being "New" meanwhile.
import { expect, test } from "vitest";
import {
  judgedAssetIds,
  noneInput,
  passInput,
  rejectInput,
  takeInput,
  verdictPlace,
} from "@/components/cast/verdicts";
import type { HeldAction } from "@/lib/held-actions";
import { castEntry } from "./test-cast";

const FROM = "/p/moonbase?state=new";
const RUN = {
  id: "set-run",
  ref: "moonbase/boom-run",
  name: "Boom, run 1",
  candidates: 3,
  favorite: 1,
  pick: 1,
  decision: null,
  raw: false,
  note: "",
};
const BOOM = castEntry("moonbase", "Boom", { state: "new", currentVersion: 3, currentRun: RUN });
const SKETCH = castEntry("moonbase", "Sketch", { state: "new", currentVersion: 2 });

test("pass with an undecided run: decision picked for the shown pick with the shown version", () => {
  expect(passInput(BOOM, FROM)).toEqual({
    kind: "pass",
    target: {
      kind: "set",
      id: "set-run",
      projectSlug: "moonbase",
      slug: "boom-run",
      name: "Boom, run 1",
    },
    number: 1,
    body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
    from: FROM,
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
});

test("pass with a run: number and version come from the same entry, `currentRun` is the run whose pick is the current version", () => {
  // Different favorite, pick and version: the request names exactly the entry's pick and current version.
  const other = castEntry("moonbase", "Hiss", {
    state: "new",
    currentVersion: 7,
    currentRun: { ...RUN, favorite: 2, pick: 3 },
  });
  expect(passInput(other, FROM)?.body).toEqual({
    kind: "picked",
    number: 3,
    makeCurrent: false,
    version: 7,
  });
  // Without a pick (does not happen for the run of the current version) only approving the version remains.
  const noPick = { ...other, currentRun: { ...RUN, pick: null } };
  expect(passInput(noPick, FROM)).toMatchObject({ kind: "approve", body: { status: "approved" } });
});

test("pass after none fits: the run gets picked for its pick with the shown version (replaces none)", () => {
  const refused = { ...BOOM, currentRun: { ...RUN, decision: "none" as const } };
  expect(passInput(refused, FROM)).toMatchObject({
    kind: "pass",
    target: { kind: "set", id: "set-run" },
    number: 1,
    body: { kind: "picked", number: 1, makeCurrent: false, version: 3 },
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
});

test("pass without a run or with a decided run: the shown version is approved", () => {
  const approve = {
    kind: "approve",
    target: {
      kind: "asset",
      id: SKETCH.assetId,
      projectSlug: "moonbase",
      slug: "sketch",
      name: "Sketch",
      version: 2,
    },
    body: { status: "approved" },
    from: FROM,
    verdictOn: { assetId: SKETCH.assetId, judges: true },
  };
  expect(passInput(SKETCH, FROM)).toEqual(approve);
  const decided = { ...SKETCH, currentRun: { ...RUN, decision: "picked" as const } };
  expect(passInput(decided, FROM)).toEqual(approve);
  // Without a current version there is nothing to approve.
  expect(passInput({ ...SKETCH, currentVersion: null }, FROM)).toBeUndefined();
});

test("take #n: picked with makeCurrent without version; in a raw set the row stays unjudged", () => {
  expect(takeInput(BOOM, 2, FROM)).toEqual({
    kind: "take",
    target: {
      kind: "set",
      id: "set-run",
      projectSlug: "moonbase",
      slug: "boom-run",
      name: "Boom, run 1",
    },
    number: 2,
    body: { kind: "picked", number: 2, makeCurrent: true },
    from: FROM,
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
  const raw = { ...BOOM, currentRun: { ...RUN, raw: true } };
  expect(takeInput(raw, 2, FROM)?.verdictOn).toEqual({ assetId: BOOM.assetId, judges: false });
  // A waiting set without a target takes from its own candidates.
  const set = castEntry("moonbase", "Styles", {
    kind: "candidate_set",
    state: "waiting",
    currentVersion: null,
    status: null,
  });
  expect(takeInput(set, 3, FROM)).toMatchObject({
    target: { kind: "set", id: set.assetId, slug: "styles", name: "Styles" },
    body: { kind: "picked", number: 3, makeCurrent: true },
  });
  // A set without a target is not a cast asset: there only a decision on the same set replaces it.
  expect(takeInput(set, 3, FROM)?.verdictOn).toBeUndefined();
  expect(takeInput(SKETCH, 1, FROM)).toBeUndefined();
});

test("none fits: with a run the decision none, without a run rejecting the shown version", () => {
  expect(noneInput(BOOM, { reasons: ["style"], note: "too colorful" }, FROM)).toMatchObject({
    kind: "none",
    target: { kind: "set", id: "set-run" },
    // The shown version: if the agent has moved the pick meanwhile, the server answers 409 `version_changed`.
    body: { kind: "none", reasons: ["style"], note: "too colorful", version: 3 },
    verdictOn: { assetId: BOOM.assetId, judges: true },
  });
  expect(rejectInput(SKETCH, "blurry", FROM)).toMatchObject({
    kind: "reject",
    target: { kind: "asset", id: SKETCH.assetId, version: 2 },
    body: { status: "rejected", reason: "blurry" },
    verdictOn: { assetId: SKETCH.assetId, judges: true },
  });
  expect(rejectInput(SKETCH, undefined, FROM)?.body).toEqual({ status: "rejected" });
});

test("verdictPlace: new and reported fix on the row, candidates without a favorite only take, otherwise in the expanded row", () => {
  expect(verdictPlace(BOOM)).toBe("row");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["fix_reported"] })).toBe("row");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["candidates"] })).toBe("none");
  expect(verdictPlace({ ...BOOM, state: "waiting", reasons: ["mentioned"] })).toBe("details");
  expect(verdictPlace({ ...BOOM, state: "in_game" })).toBe("details");
  expect(verdictPlace({ ...BOOM, currentVersion: null })).toBe("none");
  expect(verdictPlace({ ...BOOM, kind: "candidate_set" })).toBe("none");
});

test("judgedAssetIds: held, sending and arrived verdicts; failed ones not", () => {
  const action = (
    assetId: string | undefined,
    state: HeldAction["state"],
    judges = true,
  ): HeldAction => ({
    id: 1,
    kind: "approve",
    target: {
      kind: "asset",
      id: "x",
      projectSlug: "p",
      slug: "x",
      name: "X",
      version: 1,
    },
    body: {},
    key: "k",
    from: FROM,
    state,
    verdictOn: assetId === undefined ? undefined : { assetId, judges },
  });
  expect([
    ...judgedAssetIds([
      action("a", "held"),
      action("b", "sending"),
      action("c", "done"),
      action("d", "failed"),
      action(undefined, "held"),
      action("e", "held", false),
    ]),
  ]).toEqual(["a", "b", "c"]);
});
