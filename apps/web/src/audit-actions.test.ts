// Texte der Aktionen im Audit-Log (ADR 0018): `audit.action.<objekt>.<verb>`, verschachtelt, weil i18next am Punkt trennt.
import { AUDIT_ACTIONS } from "@kiste/core";
import { expect, test } from "vitest";
import de from "./locales/de.json";
import en from "./locales/en.json";

type Tree = { [key: string]: string | Tree };

/** Alle Blätter unter `tree` als Pfad mit Punkten. */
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
])("%s: jede Aktion hat einen Text, und kein Text steht ohne Aktion", (_, locale) => {
  const texts = leaves(locale.audit.action as Tree);
  for (const action of AUDIT_ACTIONS) {
    const text = texts.get(action);
    expect(typeof text === "string" && text.trim() !== "", action).toBe(true);
    // Ein Satzteil ohne Platzhalter; Angaben aus `details` zeigt die Oberfläche (#210).
    expect(String(text), action).not.toMatch(/\{\{/);
  }
  const actions = new Set<string>(AUDIT_ACTIONS);
  expect([...texts.keys()].filter((key) => !actions.has(key))).toEqual([]);
});
