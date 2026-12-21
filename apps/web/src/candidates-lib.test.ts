import type { CandidateSetDetail } from "@quirkfish/kiste-api";
import i18n from "i18next";
import { expect, test } from "vitest";
import {
  adjacent,
  awaitsBuild,
  awaitsThumbnails,
  candidateLabel,
  candidateState,
  canKeep,
  canTake,
  changeCandidateSearch,
  cursorIndex,
  fileName,
  keepName,
  parseCandidateSearch,
  type SetChoices,
  THUMBNAIL_POLLS,
  tileSizeOf,
} from "@/lib/candidates";
import "./i18n";
import { candidateSetQuery, pollForThumbnails } from "./api";
import { candidate } from "./test-utils";

const SET = "set";
const NUMBERS = [1, 2, 3, 4, 5].map((n) => candidate(SET, n));
const KEPT = {
  versionId: "v",
  assetId: "a",
  ref: "p/a",
  version: 1,
  by: null,
  at: "2026-10-19T12:00:00.000Z",
};
const NONE: SetChoices = {
  favorite: null,
  pick: null,
  decision: null,
  target: null,
  raw: false,
};
/** A target holding the pick as version `version`; `currentVersion` is its current one. */
const target = (version: number | null, currentVersion: number | null) => ({
  id: "a",
  ref: "p/a",
  name: "A",
  version,
  currentVersion,
  url: "https://kiste.example/p/p/a/a",
});
/** A human decision on pick `number`. */
const decided = (kind: "picked" | "none", number: number, favorite: number | null = null) => ({
  kind,
  pick: { number, ref: "p/a", version: null, url: null },
  favorite,
  reasons: [],
  note: "",
  by: null,
  at: "2026-01-01T00:00:00.000Z",
});

test("address: candidate and tile size; invalid values and the old `?mark=` are dropped, every key is in the result", () => {
  expect(parseCandidateSearch({ mark: "favorite", c: 12, size: "l" })).toEqual({
    c: 12,
    size: "l",
  });
  // All keys are present, even without a value: only then does the router overwrite an invalid raw value.
  expect(Object.keys(parseCandidateSearch({})).sort()).toEqual(["c", "size"]);
  // The medium size is the default and is not in the address.
  expect(parseCandidateSearch({ size: "m" }).size).toBeUndefined();
  expect(parseCandidateSearch({ size: "xl" }).size).toBeUndefined();
  for (const bad of [0, -1, 1.5, "abc", "", null, Number.NaN, 2 ** 60]) {
    expect(parseCandidateSearch({ c: bad }).c, String(bad)).toBeUndefined();
  }
  // The router reads `?c=5` as a number; other paths deliver text.
  expect(parseCandidateSearch({ c: "5" }).c).toBe(5);
});

test("address changes: invalid and empty values remove the value", () => {
  const current = parseCandidateSearch({ c: 3, size: "l" });
  expect(changeCandidateSearch(current, { c: 4 })).toEqual({ c: 4, size: "l" });
  expect(changeCandidateSearch(current, { c: undefined }).c).toBeUndefined();
  expect(changeCandidateSearch(current, { size: "bogus" }).size).toBeUndefined();
  expect(changeCandidateSearch(current, { size: "s" }).size).toBe("s");
  expect(tileSizeOf({})).toBe("m");
  expect(tileSizeOf({ size: "s" })).toBe("s");
});

test("the grid cursor: its tile, otherwise the next one after it, otherwise the last; without a cursor the first", () => {
  const list = [2, 4, 6].map((n) => candidate(SET, n));
  expect(cursorIndex(list, undefined)).toBe(0);
  expect(cursorIndex(list, 4)).toBe(1);
  expect(cursorIndex(list, 3)).toBe(1);
  expect(cursorIndex(list, 1)).toBe(0);
  expect(cursorIndex(list, 99)).toBe(2);
  expect(cursorIndex([], 3)).toBe(-1);
  expect(cursorIndex([], undefined)).toBe(-1);
});

test("neighbours by number, also from a candidate that is not in the list", () => {
  const list = [2, 4, 6].map((n) => candidate(SET, n));
  expect(adjacent(list, 4, 1)?.number).toBe(6);
  expect(adjacent(list, 4, -1)?.number).toBe(2);
  expect(adjacent(list, 6, 1)).toBeUndefined();
  expect(adjacent(list, 2, -1)).toBeUndefined();
  expect(adjacent(list, 5, 1)?.number).toBe(6);
  expect(adjacent(list, 5, -1)?.number).toBe(4);
  expect(adjacent([], 1, 1)).toBeUndefined();
});

test("favorite, pick, picked, rejected, kept: what the tile shows and what take and keep may do (ADR 0020, ADR 0021)", () => {
  const [one, two, three] = NUMBERS as [
    (typeof NUMBERS)[number],
    (typeof NUMBERS)[number],
    (typeof NUMBERS)[number],
  ];
  const kept = { ...three, promoted: KEPT };
  const set: SetChoices = {
    favorite: 1,
    pick: 2,
    decision: null,
    target: target(2, 2),
    raw: false,
  };
  // Without favorite and pick no tile shows anything, and everything is allowed.
  expect(candidateState(NONE, one)).toEqual({
    favorite: false,
    isPick: false,
    picked: false,
    rejected: false,
    current: false,
    unbuilt: false,
    kept: false,
    keeping: false,
  });
  expect([canTake(candidateState(NONE, one)), canKeep(candidateState(NONE, one))]).toEqual([
    true,
    true,
  ]);
  // The displaced favorite (#1): take and keep both work.
  const displaced = candidateState(set, one);
  expect(displaced).toMatchObject({ favorite: true, isPick: false, picked: false });
  expect([canTake(displaced), canKeep(displaced)]).toEqual([true, true]);
  // The pick (#2), its version is the target's current one: neither take nor keep. It is only "picked" after a
  // human decision.
  const pick = candidateState(set, two);
  expect(pick).toMatchObject({ isPick: true, picked: false, rejected: false, current: true });
  expect([canTake(pick), canKeep(pick)]).toEqual([false, false]);
  const picked = candidateState({ ...set, decision: decided("picked", 2, 1) }, two);
  expect(picked).toMatchObject({ isPick: true, picked: true, rejected: false, current: true });
  expect([canTake(picked), canKeep(picked)]).toEqual([false, false]);
  // After the decision the displaced favorite is neither the pick nor picked.
  expect(candidateState({ ...set, decision: decided("picked", 2, 1) }, one)).toMatchObject({
    favorite: true,
    isPick: false,
    picked: false,
  });
  // Kept (#3): take works, keep no longer does; likewise while "+ Keep" is held.
  expect([canTake(candidateState(set, kept)), canKeep(candidateState(set, kept))]).toEqual([
    true,
    false,
  ]);
  const keeping = candidateState(set, three, new Set([3]));
  expect(keeping).toMatchObject({ kept: false, keeping: true });
  expect(canKeep(keeping)).toBe(false);
  // Once the server has kept it, it is no longer "keeping".
  expect(candidateState(set, kept, new Set([3]))).toMatchObject({ kept: true, keeping: false });
  // After "none fits" the pick is rejected, not picked.
  expect(candidateState({ ...set, decision: decided("none", 2, 1) }, two)).toMatchObject({
    isPick: true,
    picked: false,
    rejected: true,
  });
});

test("take on the pick when its version is no longer the target's current one (ADR 0021)", () => {
  const two = candidate(SET, 2);
  const one = candidate(SET, 1);
  const set = (version: number | null, currentVersion: number | null): SetChoices => ({
    favorite: 2,
    pick: 2,
    decision: null,
    target: target(version, currentVersion),
    raw: false,
  });
  const take = (choices: SetChoices) => canTake(candidateState(choices, two));
  // The pick's version is the current one: no take.
  expect(take(set(3, 3))).toBe(false);
  // A later upload by the agent (v4) or another run displaced it: take brings it back.
  expect(candidateState(set(3, 4), two)).toMatchObject({ isPick: true, current: false });
  expect(take(set(3, 4))).toBe(true);
  // The pick is not yet a version in the target: take makes it one.
  expect(take(set(null, 4))).toBe(true);
  // Without a visible target (it is in another project) the pick stays without take.
  expect(take({ ...set(3, 3), target: null })).toBe(false);
  // Also when rejected: if its version is still the current one, there is pass but no take.
  const none = {
    kind: "none" as const,
    pick: null,
    favorite: 2,
    reasons: [],
    note: "",
    by: null,
    at: "2026-01-01T00:00:00.000Z",
  };
  expect(take({ ...set(3, 3), decision: none })).toBe(false);
  expect(take({ ...set(3, 4), decision: none })).toBe(true);
  // On any other candidate take works as before; `current` only applies to the pick.
  expect(candidateState(set(3, 3), one)).toMatchObject({ isPick: false, current: false });
  expect(canTake(candidateState(set(3, 3), one))).toBe(true);
  // Keep stays disabled on the pick, even when it is displaced.
  expect(canKeep(candidateState(set(3, 4), two))).toBe(false);
});

test("raw set: take on every candidate, but not on an unbuilt pick; built ones as everywhere (ADR 0021)", () => {
  /** Candidate `n` from which the agent built version `version` of the target (`set_built`). */
  const built = (n: number, version: number) =>
    candidate(SET, n, {
      targetVersion: { version, url: `https://kiste.example/p/p/a/a?v=${version}` },
    });
  const one = built(1, 1);
  const two = candidate(SET, 2);
  const three = candidate(SET, 3);
  /** Built favorite #1 (v1, the target's current version); `pick` with its version `version` in the target. */
  const raw = (pick: number, version: number | null): SetChoices => ({
    favorite: 1,
    pick,
    decision: null,
    target: target(version, 1),
    raw: true,
  });
  // The built favorite is the pick, its version the current one: no take, as in every set.
  const favorite = candidateState(raw(1, 1), one);
  expect(favorite).toMatchObject({ isPick: true, current: true, unbuilt: false });
  expect(canTake(favorite)).toBe(false);
  // An unbuilt candidate can be taken (the agent then builds it) and kept.
  const open = candidateState(raw(1, 1), two);
  expect(open).toMatchObject({ isPick: false, unbuilt: true });
  expect([canTake(open), canKeep(open)]).toEqual([true, true]);
  // A human took #2, it is not built yet: no take on the pick, although its version is not the current one; it has
  // none.
  const taken = candidateState(raw(2, null), two);
  expect(taken).toMatchObject({ isPick: true, current: false, unbuilt: true });
  expect(canTake(taken)).toBe(false);
  // Likewise without a target (the agent has not built anything yet).
  expect(canTake(candidateState({ ...raw(2, null), target: null }, two))).toBe(false);
  // The built, displaced favorite can be taken again, and so can another unbuilt one.
  expect(canTake(candidateState(raw(2, null), one))).toBe(true);
  expect(canTake(candidateState(raw(2, null), three))).toBe(true);
  // A built pick whose version is no longer the current one: take brings it back.
  const pushedAside = candidateState(raw(3, 2), built(3, 2));
  expect(pushedAside).toMatchObject({ isPick: true, current: false, unbuilt: false });
  expect(canTake(pushedAside)).toBe(true);
  // In a normal set a missing version in the target does not mean "unbuilt".
  expect(candidateState({ ...raw(2, null), raw: false }, two)).toMatchObject({ unbuilt: false });
  expect(canTake(candidateState({ ...raw(2, null), raw: false }, two))).toBe(true);
});

test("an unbuilt pick waits for the agent: only after `picked` in a raw set, as long as it has no version", () => {
  const decision = (
    kind: "picked" | "none",
    version: number | null,
    ref: string | null = "p/a",
  ) => ({
    kind,
    pick: { number: 2, ref, version, url: version === null ? null : "https://kiste.example/x" },
    favorite: 1,
    reasons: [],
    note: "",
    by: null,
    at: "2026-01-01T00:00:00.000Z",
  });
  expect(awaitsBuild({ raw: true, decision: decision("picked", null) })).toBe(true);
  // Also without a target: the agent has not built anything yet.
  expect(awaitsBuild({ raw: true, decision: decision("picked", null, null) })).toBe(true);
  expect(awaitsBuild({ raw: true, decision: decision("picked", 3) })).toBe(false);
  // "None fits" waits for no build.
  expect(awaitsBuild({ raw: true, decision: decision("none", null) })).toBe(false);
  expect(awaitsBuild({ raw: false, decision: decision("picked", null) })).toBe(false);
  expect(awaitsBuild({ raw: true, decision: null })).toBe(false);
  // Without `pick` (the target is hidden) the view cannot know.
  expect(awaitsBuild({ raw: true, decision: { ...decision("picked", null), pick: null } })).toBe(
    false,
  );
});

test("+ Keep names the new asset after the main file without extension", () => {
  const withFile = (path: string) =>
    candidate(SET, 7, {
      files: [{ path, sha256: "0".repeat(64), role: "main", size: 1, mime: "image/png" }],
    });
  expect(keepName(withFile("wing_run_3.png"))).toBe("wing_run_3");
  expect(keepName(withFile("renders/hull.v2.glb"))).toBe("hull.v2");
  expect(keepName(withFile("README"))).toBe("README");
  expect(keepName(withFile(".png"))).toBe("#7");
  expect(fileName(withFile("renders/hull.v2.glb"))).toBe("hull.v2.glb");
});

test("thumbnails are only expected for image candidates", () => {
  const withThumb = candidate(SET, 1);
  const waiting = candidate(SET, 2, { thumbnailSha256: null });
  const model = candidate(SET, 3, {
    thumbnailSha256: null,
    files: [
      { path: "a.glb", sha256: "0".repeat(64), role: "main", size: 1, mime: "model/gltf-binary" },
    ],
  });
  expect(awaitsThumbnails([withThumb])).toBe(false);
  expect(awaitsThumbnails([withThumb, waiting])).toBe(true);
  // A model never gets a thumbnail: nobody waits for it.
  expect(awaitsThumbnails([withThumb, model])).toBe(false);
  expect(awaitsThumbnails([])).toBe(false);
});

function detail(): CandidateSetDetail {
  return {
    id: SET,
    ref: "p/set",
    projectId: "id-p",
    projectSlug: "p",
    slug: "set",
    name: "Set",
    description: "",
    kind: "candidate_set",
    type: "image",
    typeAuto: true,
    tags: [],
    status: null,
    currentVersion: 5,
    openComments: 0,
    usage: { state: "never", versions: [], modified: false },
    deletedAt: null,
    deletionSuggestion: null,
    needed: null,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    url: "http://localhost:3000/p/p/sets/set",
    provenance: {},
    counts: { total: 5, kept: 0 },
    creator: null,
    previewSha256s: [],
    previewPending: false,
    derivedFrom: [],
    favorite: null,
    pick: null,
    target: null,
    decision: null,
    raw: false,
    candidates: NUMBERS,
  };
}

test('a tile\'s name gives number and marks; "Picked" only after a decision (ADR 0021)', async () => {
  const t = i18n.getFixedT("en");
  const seven = candidate(SET, 7);
  // Without a decision the pick is the agent's favorite, and the tile says nothing more.
  const undecided: SetChoices = { favorite: 7, pick: 7, decision: null, target: null, raw: false };
  expect(candidateLabel(t, seven, candidateState(undecided, seven))).toBe(
    "Candidate 7, Agent's favorite",
  );
  // German strings from de.json.
  expect(candidateLabel(i18n.getFixedT("de"), seven, candidateState(undecided, seven))).toBe(
    "Kandidat 7, Favorit des Agenten",
  );
  // A human picked #7 instead of the favorite #12.
  const set: SetChoices = { ...undecided, favorite: 12, decision: decided("picked", 7, 12) };
  expect(candidateLabel(t, candidate(SET, 3), candidateState(set, candidate(SET, 3)))).toBe(
    "Candidate 3",
  );
  const twelve = candidate(SET, 12, { promoted: KEPT });
  expect(candidateLabel(t, twelve, candidateState(set, twelve))).toBe(
    "Candidate 12, Agent's favorite, Kept",
  );
  expect(candidateLabel(t, seven, candidateState(set, seven))).toBe("Candidate 7, Picked");
  expect(
    candidateLabel(i18n.getFixedT("de"), seven, candidateState({ ...set, favorite: 7 }, seven)),
  ).toBe("Kandidat 7, Favorit des Agenten, Gewählt");
  expect(
    candidateLabel(t, seven, candidateState({ ...set, decision: decided("none", 7, 12) }, seven)),
  ).toBe("Candidate 7, Rejected");
  const four = candidate(SET, 4);
  expect(candidateLabel(t, four, candidateState(set, four, new Set([4])))).toBe(
    "Candidate 4, Keeping …",
  );
});

test("the candidates query polls for thumbnails while some are missing", () => {
  const waiting = { ...detail(), candidates: [candidate(SET, 1, { thumbnailSha256: null })] };
  const done = { ...detail(), candidates: [candidate(SET, 1)] };
  const state = (data: CandidateSetDetail | undefined, dataUpdateCount: number) => ({
    state: { data, dataUpdateCount },
  });
  expect(pollForThumbnails(state(waiting, 1))).toBe(3000);
  expect(pollForThumbnails(state(done, 1))).toBe(false);
  expect(pollForThumbnails(state(undefined, 0))).toBe(false);
  // After 40 requests it gives up (an image that never gets a thumbnail must not poll forever).
  expect(pollForThumbnails(state(waiting, THUMBNAIL_POLLS))).toBe(false);
  expect(candidateSetQuery(SET).refetchInterval).toBe(pollForThumbnails);
});
