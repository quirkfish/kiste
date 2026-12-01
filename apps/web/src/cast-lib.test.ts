import { expect, test } from "vitest";
import {
  type CastEntry,
  castGroups,
  defaultCastState,
  parseCastSearch,
  shownStates,
  standOf,
  usageDir,
  usageLabel,
} from "@/lib/cast";
import { castEntry } from "./test-cast";

const COUNTS = { waiting: 0, new: 2, in_game: 3, needed: 0, left_game: 1, never: 4 };

test("parseCastSearch: only known values, every key is in the result", () => {
  expect(parseCastSearch({})).toEqual({ state: undefined, type: undefined, open: undefined });
  expect(parseCastSearch({ state: "in_game", type: "audio", open: " anchor " })).toEqual({
    state: "in_game",
    type: "audio",
    open: "anchor",
  });
  expect(parseCastSearch({ state: "all" }).state).toBe("all");
  expect(parseCastSearch({ state: "bogus", type: "picture", open: "" })).toEqual({
    state: undefined,
    type: undefined,
    open: undefined,
  });
});

test('shownStates: without a sync only "Waiting for you", "New", "Needed" and "Stock" (never)', () => {
  expect(shownStates(true)).toEqual(["waiting", "new", "in_game", "needed", "left_game", "never"]);
  // "Needed" (ADR 0028) does not need a sync.
  expect(shownStates(false)).toEqual(["waiting", "new", "needed", "never"]);
});

test('defaultCastState: the first non-empty state in ranking order, otherwise "All"', () => {
  expect(defaultCastState(COUNTS, true)).toBe("new");
  expect(defaultCastState({ ...COUNTS, waiting: 1 }, true)).toBe("waiting");
  expect(defaultCastState({ ...COUNTS, new: 0 }, true)).toBe("in_game");
  // Without a sync the game states do not count.
  expect(defaultCastState({ ...COUNTS, new: 0 }, false)).toBe("never");
  expect(
    defaultCastState({ waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 }, true),
  ).toBe("all");
});

test("usageLabel: the consumer before the path when it is not called `default` or there are several (ADR 0026)", () => {
  expect(usageLabel("sfx/boom.wav", "moonbase-game")).toBe("moonbase-game · sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", "default")).toBe("sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", "default", true)).toBe("default · sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", null)).toBe("sfx/boom.wav");
});

test("usageDir: the directory of the in-game path; empty in the root directory", () => {
  expect(usageDir("assets/sfx/boom.wav")).toBe("assets/sfx");
  expect(usageDir("boom.wav")).toBe("");
  expect(usageDir(null)).toBe("");
});

test("castGroups: in game by directory, otherwise by type; groups alphabetical, server order within", () => {
  const game = (name: string, path: string) =>
    castEntry("moonbase", name, {
      state: "in_game",
      usage: {
        state: "in_game",
        version: 1,
        path,
        morePaths: 0,
        until: null,
        consumer: "default",
        consumers: 1,
      },
    });
  const entries = [
    game("Hiss", "sfx/hiss.wav"),
    game("Hero", "sprites/hero.png"),
    game("Boom", "sfx/boom.wav"),
  ];
  expect(castGroups(entries, "in_game").map((g) => [g.key, g.entries.map((e) => e.name)])).toEqual([
    ["sfx", ["Hiss", "Boom"]],
    ["sprites", ["Hero"]],
  ]);

  const typed = [
    castEntry("moonbase", "Sound", { type: "audio" }),
    castEntry("moonbase", "Picture", { type: "image" }),
    castEntry("moonbase", "Sound 2", { type: "audio" }),
  ];
  // The view sorts types by their displayed name; here the key serves as the name.
  expect(castGroups(typed, "new").map((g) => [g.key, g.entries.map((e) => e.name)])).toEqual([
    ["audio", ["Sound", "Sound 2"]],
    ["image", ["Picture"]],
  ]);
  const label = (key: string) => ({ audio: "Sound", image: "Picture" })[key] ?? key;
  expect(castGroups(typed, "new", label).map((g) => g.key)).toEqual(["image", "audio"]);
});

test("standOf: the status sentence for each situation", () => {
  const stand = (entry: CastEntry) => standOf(entry, true);
  // New and replaces a version in game.
  expect(
    stand(
      castEntry("k", "A", {
        state: "new",
        currentVersion: 3,
        compareVersion: 2,
        usage: {
          state: "in_game",
          version: 2,
          path: "a.png",
          morePaths: 0,
          until: null,
          consumer: "default",
          consumers: 1,
        },
      }),
    ),
  ).toEqual({ key: "replaces", values: { version: 2 } });
  // New, never in game.
  expect(stand(castEntry("k", "A", { state: "new", compareVersion: 1 }))).toEqual({
    key: "notYetInGame",
  });
  // The game uses a version other than the current one.
  expect(
    stand(
      castEntry("k", "A", {
        state: "in_game",
        currentVersion: 3,
        usage: {
          state: "in_game",
          version: 2,
          path: "a.png",
          morePaths: 0,
          until: null,
          consumer: "default",
          consumers: 1,
        },
      }),
    ),
  ).toEqual({ key: "gameUses", values: { game: 2, current: 3 } });
  // In game with the current version: no sentence.
  expect(
    stand(
      castEntry("k", "A", {
        state: "in_game",
        currentVersion: 2,
        usage: {
          state: "in_game",
          version: 2,
          path: "a.png",
          morePaths: 0,
          until: null,
          consumer: "default",
          consumers: 1,
        },
      }),
    ),
  ).toBeUndefined();
  // No longer in game, with and without a deletion suggestion.
  const left = castEntry("k", "A", {
    state: "left_game",
    usage: {
      state: "left_game",
      version: 1,
      path: "a.png",
      morePaths: 0,
      until: "2026-11-19T10:00:00.000Z",
      consumer: "default",
      consumers: 0,
    },
  });
  expect(stand(left)).toEqual({
    key: "until",
    values: { until: "2026-11-19T10:00:00.000Z" },
    deletion: false,
  });
  expect(stand({ ...left, deletionSuggested: true })).toMatchObject({ deletion: true });
  // Without a sync Kiste does not know what is in game: no "not yet in game"; "replaces v1" stays.
  expect(standOf(castEntry("k", "A", { state: "new" }), false)).toBeUndefined();
  expect(standOf(castEntry("k", "A", { state: "new", compareVersion: 1 }), false)).toEqual({
    key: "replaces",
    values: { version: 1 },
  });
});
