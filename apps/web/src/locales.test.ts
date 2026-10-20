import { SEARCH_SORTS } from "@kiste/core";
import { expect, test } from "vitest";
import de from "./locales/de.json";
import en from "./locales/en.json";

/** Alle Texte eines verschachtelten Objekts als `a.b.c` mit den Platzhaltern `{{name}}` des Textes. */
function flatten(tree: object, prefix = "", into: Record<string, string[]> = {}) {
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") {
      into[prefix + key] = [...value.matchAll(/{{(\w+)}}/g)].map((m) => String(m[1])).sort();
    } else {
      flatten(value, `${prefix}${key}.`, into);
    }
  }
  return into;
}

test("Deutsch und Englisch haben dieselben Texte und Platzhalter", () => {
  expect(flatten(de)).toEqual(flatten(en));
});

test("der Eingang kennt weder Zuweisung noch Fälligkeit (Anforderungen, Abschnitt 7)", () => {
  const words = /\b(assign\w*|due|deadline|overdue)\b|zuweis|zugewiesen|fällig|\bfrist/;
  expect(JSON.stringify([de.inbox, en.inbox]).toLowerCase()).not.toMatch(words);
});

test("jede Sortierung der Suche hat einen Text, denn das Auswahlfeld zeigt alle", () => {
  expect(Object.keys(de.assets.sort).sort()).toEqual([...SEARCH_SORTS].sort());
});
