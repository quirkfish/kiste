import { KisteApiError, type ProjectRole, type User } from "@kiste/api";
import i18n from "i18next";
import { expect, test } from "vitest";
import { buildThreads, fixingVersions, mayChange } from "./lib/comments";
import { errorText } from "./lib/errors";
import { comment } from "./test-comments";
import { version } from "./test-utils";
import "./i18n";

const ANNA = { id: "u3", handle: "anna", name: "Anna", kind: "human" } as const;
const ME: User = { id: "u1", handle: "rainer", name: "Rainer", kind: "human", isAdmin: false };

test("Threads: Wurzeln in der Reihenfolge der Liste, Antworten an ihrer Wurzel, älteste zuerst", () => {
  const list = [
    comment("a", "c1"),
    comment("a", "c2", { parentId: "c1" }),
    comment("a", "c3", { version: 2 }),
    comment("a", "c4", { parentId: "c1" }),
  ];
  expect(buildThreads(list).map((t) => [t.root.id, t.replies.map((r) => r.id)])).toEqual([
    ["c1", ["c2", "c4"]],
    ["c3", []],
  ]);
  expect(buildThreads([])).toEqual([]);
});

// Wer darf ändern und löschen (ADR 0016): [eigener, fremder, autorloser Kommentar (Admin-Token)] je Rolle im Projekt.
// Von Hand geschrieben, nicht aus `can` berechnet; `undefined` heißt: Die Rolle ist (noch) nicht bekannt oder fehlt.
const MAY_CHANGE: [ProjectRole | undefined, [boolean, boolean, boolean]][] = [
  [undefined, [false, false, false]],
  ["viewer", [false, false, false]],
  ["commenter", [true, false, false]],
  ["editor", [true, false, false]],
  ["project_admin", [true, true, true]],
];

test.each(MAY_CHANGE)("ändern und löschen mit Rolle %s", (role, expected) => {
  const own = comment("a", "c1", { author: ME });
  const foreign = comment("a", "c2", { author: ANNA });
  const token = comment("a", "c3", { author: null });
  expect([own, foreign, token].map((c) => mayChange(ME, c, role))).toEqual(expected);
  // Globale Admins dürfen alles, mit jeder Rolle und ohne.
  expect([own, foreign, token].map((c) => mayChange({ ...ME, isAdmin: true }, c, role))).toEqual([
    true,
    true,
    true,
  ]);
  // Ohne angemeldete Person nichts.
  expect(mayChange(null, own, role)).toBe(false);
  expect(mayChange(undefined, own, role)).toBe(false);
});

test("beheben kann einen Kommentar nur eine spätere Version, die neueste zuerst", () => {
  const versions = [1, 2, 3, 4].map((n) => version("a", n));
  expect(fixingVersions(versions, 2).map((v) => v.number)).toEqual([4, 3]);
  expect(fixingVersions(versions, 4)).toEqual([]);
  // Die Liste des Aufrufers bleibt, wie sie ist.
  expect(versions.map((v) => v.number)).toEqual([1, 2, 3, 4]);
});

test("Fehlertexte stehen in der Sprache der Oberfläche, unter comments.errors vor errors", () => {
  const [en, de] = [i18n.getFixedT("en"), i18n.getFixedT("de")];
  const api = (status: number, code: string, message: string) =>
    new KisteApiError(status, { error: { code, message } });
  const text = (t: typeof en, error: Error) => errorText(t, error, "comments");

  // Der Konflikt beim Löschen hat einen eigenen übersetzten Text; weder die (deutsche) Meldung des Servers noch der
  // allgemeine Text für `conflict` („Kiste ist bereits eingerichtet“) erscheint.
  const conflict = api(
    409,
    "conflict",
    "Der Kommentar hat Antworten anderer; löschen kann ihn dann nur ein Admin",
  );
  expect(text(en, conflict)).toBe(
    "This comment has replies from others; only an admin can delete it.",
  );
  expect(text(de, conflict)).toBe(
    "Dieser Kommentar hat Antworten anderer; nur ein Admin kann ihn löschen.",
  );
  expect(errorText(en, conflict)).toBe("Kiste is already set up"); // ohne den Bereich gälte der allgemeine Text

  expect(text(en, api(403, "forbidden", "x"))).toMatch(/only your own comments/);
  expect(text(de, api(403, "forbidden", "x"))).toMatch(/Nur eigene Kommentare/);
  expect(text(en, api(404, "not_found", "x"))).toBe("This comment no longer exists.");
  // Ein Ort, den der Server ablehnt (die Art passt nicht zur Datei), hat einen eigenen Text statt „Unbekannter Fehler“.
  expect(
    text(en, api(422, "anchor_invalid", "Ungültiger Anker: x muss zwischen 0 und 1 liegen")),
  ).toMatch(/place of this comment/);
  expect(text(de, api(422, "anchor_invalid", "x"))).toMatch(/Ort dieses Kommentars/);
  expect(text(en, api(500, "internal_error", "x"))).toBe("Internal server error");
  expect(text(en, api(418, "teapot", "x"))).toBe("Unknown error");
});
