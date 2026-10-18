import { expect, test } from "vitest";
import { parseVersionSearch } from "@/lib/asset-version";

test("Versionsnummer aus der Adresse; Ungültiges fällt weg, der Schlüssel bleibt", () => {
  expect(parseVersionSearch({ v: 3 })).toEqual({ v: 3 });
  expect(parseVersionSearch({ v: "3" })).toEqual({ v: 3 });
  expect(parseVersionSearch({ v: "03" })).toEqual({ v: 3 });
  for (const v of [0, -1, 1.5, "abc", "", true, null, [1], {}, undefined]) {
    // `toStrictEqual`: Der Schlüssel muss mit dem Wert `undefined` im Ergebnis stehen (Router-Merge).
    expect(parseVersionSearch({ v })).toStrictEqual({ v: undefined });
  }
  expect(parseVersionSearch({})).toStrictEqual({ v: undefined });
});
