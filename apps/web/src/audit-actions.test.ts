// Texts of the audit log actions (ADR 0018): `audit.action.<object>.<verb>`, nested because i18next splits at the dot.
import { AUDIT_ACTIONS } from "@kiste/core";
import { expect, test } from "vitest";
import de from "./locales/de.json";
import en from "./locales/en.json";

type Tree = { [key: string]: string | Tree };

/** All leaves under `tree` as a dotted path. */
function leaves(tree: Tree, prefix = ""): Map<string, string | Tree> {
  const result = new Map<string, string | Tree>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object") {
      for (const [p, v] of leaves(value, path)) result.set(p, v);
    } else {
      result.set(path, value);
    }
  }
  return result;
}

test.each([
  ["de", de],
  ["en", en],
])("%s: every action has a text, and no text exists without an action", (_, locale) => {
  const texts = leaves(locale.audit.action as Tree);
  for (const action of AUDIT_ACTIONS) {
    const text = texts.get(action);
    expect(typeof text === "string" && text.trim() !== "", action).toBe(true);
    // A phrase without placeholders; the UI shows the values from `details` itself.
    expect(String(text), action).not.toMatch(/\{\{/);
  }
  const actions = new Set<string>(AUDIT_ACTIONS);
  expect([...texts.keys()].filter((key) => !actions.has(key))).toEqual([]);
});
