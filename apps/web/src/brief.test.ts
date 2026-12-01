import i18n from "i18next";
import { expect, test } from "vitest";
import "./i18n";
import { briefText } from "./lib/brief";

const en = i18n.getFixedT("en");
const de = i18n.getFixedT("de");

test("brief: search text, type and references make a brief for the agent", () => {
  const input = {
    q: "calm space ambience",
    type: "audio" as const,
    refs: ["moonbase/hangar-ambience", "moonbase/drone"],
  };
  expect(briefText(en, input)).toBe(
    [
      "Create a new asset: calm space ambience",
      "Type: Audio",
      "References (for orientation, do not copy): moonbase/hangar-ambience, moonbase/drone",
      'Deliver the results as a candidate set in Kiste: kiste set create moonbase "<name>, run 1"',
    ].join("\n"),
  );
  // German brief from de.json.
  expect(briefText(de, { ...input, q: "ruhige Weltraum-Musik" })).toBe(
    [
      "Erzeuge ein neues Asset: ruhige Weltraum-Musik",
      "Typ: Audio",
      "Vorbilder (zur Orientierung, nicht kopieren): moonbase/hangar-ambience, moonbase/drone",
      'Lege die Ergebnisse als Kandidaten-Set in Kiste ab: kiste set create moonbase "<Name>, Lauf 1"',
    ].join("\n"),
  );
});

test("brief: what is missing is missing in the text too; the project comes from the choice, otherwise from the first reference", () => {
  expect(briefText(en, { refs: [] })).toBe(
    [
      "Create a new asset: (describe what is needed)",
      'Deliver the results as a candidate set in Kiste: kiste set create <project> "<name>, run 1"',
    ].join("\n"),
  );
  // The library's project takes precedence; without a choice, the first reference's project applies.
  expect(briefText(en, { refs: ["mars-base/cabin"], project: "moonbase" })).toContain(
    'kiste set create moonbase "',
  );
  expect(briefText(en, { refs: ["mars-base/cabin"] })).toContain('kiste set create mars-base "');
});

test("brief: the search text stays text, even if it looks like a command", () => {
  const brief = briefText(en, { q: '$(rm -rf ~) "x"', refs: [] });
  expect(brief.split("\n")[0]).toBe('Create a new asset: $(rm -rf ~) "x"');
  // It is only in the first line; the command below stays the template's.
  expect(brief.split("\n")).toHaveLength(2);
});

test("brief: a project that is not a slug never appears in the command (the address may come from a foreign link)", () => {
  for (const project of ["$(rm -rf ~)", "a b", 'x"; rm -rf ~; echo "', "`id`", "Ünicode"]) {
    const brief = briefText(en, { refs: ["mars-base/cabin"], project });
    expect(brief, project).toContain('kiste set create mars-base "');
    expect(briefText(en, { refs: [], project }), project).toContain('kiste set create <project> "');
  }
  // The reference must also start with a slug, otherwise the placeholder stays.
  expect(briefText(en, { refs: ["$(x)/cabin"] })).toContain('kiste set create <project> "');
});
