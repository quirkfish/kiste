import { expect, test } from "vitest";
import { compareSearch, parseCompareSearch } from "@/lib/asset-compare";

test("a und b aus der Adresse, als Zahl oder Text", () => {
  expect(parseCompareSearch({ a: 3, b: 5 })).toEqual({ a: 3, b: 5 });
  expect(parseCompareSearch({ a: "3", b: "05" })).toEqual({ a: 3, b: 5 });
  // Die Reihenfolge bleibt, wie sie in der Adresse steht: Die linke Seite ist, was der Link sagt.
  expect(parseCompareSearch({ a: 5, b: 3 })).toEqual({ a: 5, b: 3 });
});

test("Ungültiges fällt weg, der Schlüssel bleibt (Router-Merge)", () => {
  for (const raw of [0, -1, 1.5, "abc", "", true, null, [1], {}, undefined]) {
    // `toStrictEqual`: Beide Schlüssel müssen mit dem Wert `undefined` im Ergebnis stehen.
    expect(parseCompareSearch({ a: raw, b: raw }), String(raw)).toStrictEqual({
      a: undefined,
      b: undefined,
    });
    expect(parseCompareSearch({ a: 2, b: raw })).toStrictEqual({ a: 2, b: undefined });
    expect(parseCompareSearch({ a: raw, b: 2 })).toStrictEqual({ a: undefined, b: 2 });
  }
  expect(parseCompareSearch({})).toStrictEqual({ a: undefined, b: undefined });
});

test("dieselbe Version zweimal ist kein Vergleich: b fällt weg", () => {
  expect(parseCompareSearch({ a: 3, b: 3 })).toStrictEqual({ a: 3, b: undefined });
  expect(parseCompareSearch({ a: "3", b: 3 })).toStrictEqual({ a: 3, b: undefined });
  // Zwei ungültige Werte sind nicht „gleich“, nur beide leer.
  expect(parseCompareSearch({ a: "x", b: "x" })).toStrictEqual({ a: undefined, b: undefined });
});

test("zwei gewählte Versionen: die ältere links, die neuere rechts, in jeder Reihenfolge des Wählens", () => {
  expect(compareSearch(3, 5)).toEqual({ a: 3, b: 5 });
  expect(compareSearch(5, 3)).toEqual({ a: 3, b: 5 });
});
