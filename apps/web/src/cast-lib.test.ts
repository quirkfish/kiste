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

test("parseCastSearch: nur bekannte Werte, jeder Schlüssel steht im Ergebnis", () => {
  expect(parseCastSearch({})).toEqual({ state: undefined, type: undefined, open: undefined });
  expect(parseCastSearch({ state: "in_game", type: "audio", open: " anker " })).toEqual({
    state: "in_game",
    type: "audio",
    open: "anker",
  });
  expect(parseCastSearch({ state: "all" }).state).toBe("all");
  expect(parseCastSearch({ state: "bogus", type: "bild", open: "" })).toEqual({
    state: undefined,
    type: undefined,
    open: undefined,
  });
});

test("shownStates: ohne Abgleich nur „Wartet auf dich“, „Neu“, „Gebraucht“ und „Bestand“ (never)", () => {
  expect(shownStates(true)).toEqual(["waiting", "new", "in_game", "needed", "left_game", "never"]);
  // „Gebraucht“ (ADR 0028) braucht keinen Abgleich.
  expect(shownStates(false)).toEqual(["waiting", "new", "needed", "never"]);
});

test("defaultCastState: der erste nicht leere Zustand in der Rangfolge, sonst „Alle“", () => {
  expect(defaultCastState(COUNTS, true)).toBe("new");
  expect(defaultCastState({ ...COUNTS, waiting: 1 }, true)).toBe("waiting");
  expect(defaultCastState({ ...COUNTS, new: 0 }, true)).toBe("in_game");
  // Ohne Abgleich zählen die Spiel-Zustände nicht mit.
  expect(defaultCastState({ ...COUNTS, new: 0 }, false)).toBe("never");
  expect(
    defaultCastState({ waiting: 0, new: 0, in_game: 0, needed: 0, left_game: 0, never: 0 }, true),
  ).toBe("all");
});

test("usageLabel: der Verbraucher vor dem Pfad, wenn er nicht `default` heißt oder es mehrere gibt (ADR 0026)", () => {
  expect(usageLabel("sfx/boom.wav", "kritzel-spiel")).toBe("kritzel-spiel · sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", "default")).toBe("sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", "default", true)).toBe("default · sfx/boom.wav");
  expect(usageLabel("sfx/boom.wav", null)).toBe("sfx/boom.wav");
});

test("usageDir: das Verzeichnis des Pfads im Spiel; im Wurzelverzeichnis leer", () => {
  expect(usageDir("assets/sfx/boom.wav")).toBe("assets/sfx");
  expect(usageDir("boom.wav")).toBe("");
  expect(usageDir(null)).toBe("");
});

test("castGroups: im Spiel nach Verzeichnis, sonst nach Typ; Gruppen alphabetisch, Reihenfolge des Servers darin", () => {
  const game = (name: string, path: string) =>
    castEntry("kritzel", name, {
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
    game("Zischen", "sfx/zischen.wav"),
    game("Held", "sprites/held.png"),
    game("Boom", "sfx/boom.wav"),
  ];
  expect(castGroups(entries, "in_game").map((g) => [g.key, g.entries.map((e) => e.name)])).toEqual([
    ["sfx", ["Zischen", "Boom"]],
    ["sprites", ["Held"]],
  ]);

  const typed = [
    castEntry("kritzel", "Ton", { type: "audio" }),
    castEntry("kritzel", "Bild", { type: "image" }),
    castEntry("kritzel", "Ton 2", { type: "audio" }),
  ];
  // Die Typen ordnet die Ansicht nach ihrem angezeigten Namen; hier der Schlüssel als Name.
  expect(castGroups(typed, "new").map((g) => [g.key, g.entries.map((e) => e.name)])).toEqual([
    ["audio", ["Ton", "Ton 2"]],
    ["image", ["Bild"]],
  ]);
  const label = (key: string) => ({ audio: "Ton", image: "Bild" })[key] ?? key;
  expect(castGroups(typed, "new", label).map((g) => g.key)).toEqual(["image", "audio"]);
});

test("standOf: der Satz zum Stand je Lage", () => {
  const stand = (entry: CastEntry) => standOf(entry, true);
  // Neu und ersetzt eine Version im Spiel.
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
  // Neu, nie im Spiel.
  expect(stand(castEntry("k", "A", { state: "new", compareVersion: 1 }))).toEqual({
    key: "notYetInGame",
  });
  // Das Spiel nutzt eine andere Version als die aktuelle.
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
  // Im Spiel mit der aktuellen Version: kein Satz.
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
  // Nicht mehr im Spiel, mit und ohne Löschvorschlag.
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
  // Ohne Abgleich weiß Kiste nicht, was im Spiel ist: kein „noch nicht im Spiel“; „ersetzt v1“ bleibt.
  expect(standOf(castEntry("k", "A", { state: "new" }), false)).toBeUndefined();
  expect(standOf(castEntry("k", "A", { state: "new", compareVersion: 1 }), false)).toEqual({
    key: "replaces",
    values: { version: 1 },
  });
});
