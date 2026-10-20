import i18n from "i18next";
import { expect, test } from "vitest";
import "./i18n";
import { briefText } from "./lib/brief";

const en = i18n.getFixedT("en");
const de = i18n.getFixedT("de");

test("Brief: Suchtext, Typ und Referenzen ergeben einen Auftrag für den Agenten", () => {
  const input = {
    q: "calm space ambience",
    type: "audio" as const,
    refs: ["space-boys/hangar-ambience", "space-boys/drone"],
  };
  expect(briefText(en, input)).toBe(
    [
      "Create a new asset: calm space ambience",
      "Type: Audio",
      "References (for orientation, do not copy): space-boys/hangar-ambience, space-boys/drone",
      'Deliver the results as a candidate set in Kiste: kiste set create space-boys "<name>, run 1"',
    ].join("\n"),
  );
  expect(briefText(de, { ...input, q: "ruhige Weltraum-Musik" })).toBe(
    [
      "Erzeuge ein neues Asset: ruhige Weltraum-Musik",
      "Typ: Audio",
      "Vorbilder (zur Orientierung, nicht kopieren): space-boys/hangar-ambience, space-boys/drone",
      'Lege die Ergebnisse als Kandidaten-Set in Kiste ab: kiste set create space-boys "<Name>, Lauf 1"',
    ].join("\n"),
  );
});

test("Brief: was fehlt, fehlt auch im Text; das Projekt kommt aus der Wahl, sonst aus der ersten Referenz", () => {
  expect(briefText(en, { refs: [] })).toBe(
    [
      "Create a new asset: (describe what is needed)",
      'Deliver the results as a candidate set in Kiste: kiste set create <project> "<name>, run 1"',
    ].join("\n"),
  );
  // Das Projekt der Bibliothek geht vor; ohne Wahl gilt das der ersten Referenz.
  expect(briefText(en, { refs: ["moon-base/cabin"], project: "space-boys" })).toContain(
    'kiste set create space-boys "',
  );
  expect(briefText(en, { refs: ["moon-base/cabin"] })).toContain('kiste set create moon-base "');
});

test("Brief: der Suchtext bleibt Text, auch wenn er wie ein Befehl aussieht", () => {
  const brief = briefText(en, { q: '$(rm -rf ~) "x"', refs: [] });
  expect(brief.split("\n")[0]).toBe('Create a new asset: $(rm -rf ~) "x"');
  // Er steht nur in der ersten Zeile; der Befehl darunter bleibt der der Vorlage.
  expect(brief.split("\n")).toHaveLength(2);
});

test("Brief: ein Projekt, das kein Slug ist, steht nie im Befehl (die Adresse kann aus einem fremden Link stammen)", () => {
  for (const project of ["$(rm -rf ~)", "a b", 'x"; rm -rf ~; echo "', "`id`", "Ünicode"]) {
    const brief = briefText(en, { refs: ["moon-base/cabin"], project });
    expect(brief, project).toContain('kiste set create moon-base "');
    expect(briefText(en, { refs: [], project }), project).toContain('kiste set create <project> "');
  }
  // Auch die Referenz muss ein Slug vorn haben, sonst bleibt der Platzhalter.
  expect(briefText(en, { refs: ["$(x)/cabin"] })).toContain('kiste set create <project> "');
});
