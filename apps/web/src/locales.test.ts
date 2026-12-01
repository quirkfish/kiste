import { AUDIT_ACTIONS, SEARCH_SORTS } from "@kiste/core";
import { expect, test } from "vitest";
import de from "./locales/de.json";
import en from "./locales/en.json";

/** All texts of a nested object as `a.b.c` with the text's `{{name}}` placeholders. */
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

test("German and English have the same texts and placeholders", () => {
  expect(flatten(de)).toEqual(flatten(en));
});

test("the start page knows neither assignment nor due dates (requirements, section 7)", () => {
  // The German stems match the same words in de.json.
  const words = /\b(assign\w*|due|deadline|overdue)\b|zuweis|zugewiesen|fällig|\bfrist/;
  expect(JSON.stringify([de.start, en.start]).toLowerCase()).not.toMatch(words);
});

test("every search sort order has a text, because the select shows all of them", () => {
  expect(Object.keys(de.assets.sort).sort()).toEqual([...SEARCH_SORTS].sort());
});

test("every object prefix of the audit catalog has a group name for the action filter, and no name exists without a prefix", () => {
  const prefixes = [...new Set(AUDIT_ACTIONS.map((action) => action.split(".")[0]))].sort();
  expect(Object.keys(de.audit.group).sort()).toEqual(prefixes);
  expect(Object.keys(en.audit.group).sort()).toEqual(prefixes);
});
