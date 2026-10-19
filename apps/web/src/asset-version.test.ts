import { expect, test } from "vitest";
import { parseVersionNumber, parseVersionSearch } from "@/lib/asset-version";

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

test("Versionsnummer: ganze Zahlen ab 1 als Zahl oder Ziffernfolge, sonst nichts", () => {
  expect(parseVersionNumber(7)).toBe(7);
  expect(parseVersionNumber("007")).toBe(7);
  // Schreibweisen, die `Number()` als Zahl läse, sind keine Versionsnummern.
  for (const raw of ["0x10", "1e1", "+3", " 3", "3 ", "3.0", "-2", "Infinity", "9".repeat(20)]) {
    expect(parseVersionNumber(raw), String(raw)).toBeUndefined();
  }
  expect(parseVersionNumber(Number.NaN)).toBeUndefined();
  expect(parseVersionNumber(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
});
