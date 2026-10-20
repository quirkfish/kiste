import { describe, expect, test } from "vitest";
import {
  compared,
  finaleParam,
  MAX_COMPARED,
  parseFinaleNumbers,
  parseFinaleSearch,
  toggleCompared,
} from "@/lib/finale";
import { candidate } from "./test-candidates";

describe("parseFinaleNumbers", () => {
  test("liest die Liste aus der Adresse", () => {
    expect(parseFinaleNumbers("3,11,18")).toEqual([3, 11, 18]);
    expect(parseFinaleNumbers(" 3 , 11 ")).toEqual([3, 11]);
  });

  test("der Router liest eine einzelne Zahl als Zahl, eine Liste in Klammern als Liste", () => {
    expect(parseFinaleNumbers(5)).toEqual([5]);
    expect(parseFinaleNumbers([3, 11])).toEqual([3, 11]);
    expect(parseFinaleNumbers(["3", "x", 4.5, 0, -2, 7])).toEqual([3, 7]);
  });

  test("Ungültiges fällt weg, doppelte zählen einmal, die Reihenfolge ist aufsteigend", () => {
    expect(parseFinaleNumbers("18,x,3,3,0,-4,2.5,11")).toEqual([3, 11, 18]);
    expect(parseFinaleNumbers("")).toEqual([]);
    expect(parseFinaleNumbers(undefined)).toEqual([]);
    expect(parseFinaleNumbers({})).toEqual([]);
    expect(parseFinaleNumbers(true)).toEqual([]);
  });
});

describe("parseFinaleSearch", () => {
  test("die Adresse hält die Liste kanonisch: aufsteigend, ohne Doppelte", () => {
    expect(parseFinaleSearch({ c: "18,3,11,3" })).toEqual({ c: "3,11,18" });
    expect(parseFinaleSearch({ c: 5 })).toEqual({ c: "5" });
  });

  test("ohne gültige Zahl fehlt der Wert, und der Schlüssel steht trotzdem da (der Router überschreibt so einen Rohwert)", () => {
    const parsed = parseFinaleSearch({ c: "x" });
    expect(parsed).toEqual({ c: undefined });
    expect("c" in parsed).toBe(true);
    expect(parseFinaleSearch({})).toEqual({ c: undefined });
  });
});

describe("compared", () => {
  const set = (marks: Record<number, "favorite" | "rejected">, total = 12) =>
    Array.from({ length: total }, (_, i) =>
      candidate("s", i + 1, { mark: marks[i + 1] ?? "none" }),
    );

  test("die Favoriten aus der Adresse, nach Nummer", () => {
    const all = set({ 3: "favorite", 11: "favorite", 12: "favorite" });
    const result = compared(all, [11, 3]);
    expect(result.shown.map((c) => c.number)).toEqual([3, 11]);
    expect(result.favorites.map((c) => c.number)).toEqual([3, 11, 12]);
  });

  test("was kein Favorit ist (oder es nicht gibt), wird nicht verglichen", () => {
    const all = set({ 3: "favorite", 5: "rejected", 11: "favorite" });
    expect(compared(all, [3, 5, 11, 99]).shown.map((c) => c.number)).toEqual([3, 11]);
  });

  test("ohne Adresse oder mit weniger als zwei gültigen Nummern gelten die ersten Favoriten", () => {
    const all = set({ 2: "favorite", 4: "favorite", 6: "favorite" });
    expect(compared(all, []).shown.map((c) => c.number)).toEqual([2, 4, 6]);
    expect(compared(all, [4]).shown.map((c) => c.number)).toEqual([2, 4, 6]);
    expect(compared(all, [4, 5]).shown.map((c) => c.number)).toEqual([2, 4, 6]);
  });

  test("höchstens vier: bei mehr Favoriten die ersten vier, bei mehr Nummern in der Adresse auch", () => {
    const all = set({ 1: "favorite", 2: "favorite", 3: "favorite", 4: "favorite", 5: "favorite" });
    expect(compared(all, []).shown.map((c) => c.number)).toEqual([1, 2, 3, 4]);
    expect(compared(all, [1, 2, 3, 4, 5]).shown.map((c) => c.number)).toEqual([1, 2, 3, 4]);
    expect(compared(all, [2, 3, 5]).shown.map((c) => c.number)).toEqual([2, 3, 5]);
    expect(MAX_COMPARED).toBe(4);
  });

  test("mit weniger als zwei Favoriten gibt es nichts zu vergleichen", () => {
    expect(compared(set({}), []).shown).toEqual([]);
    expect(compared(set({ 4: "favorite" }), [4]).shown).toEqual([]);
  });
});

describe("finaleParam", () => {
  test("die Nummern der ersten vier Favoriten, kommagetrennt", () => {
    const all = Array.from({ length: 6 }, (_, i) => candidate("s", i + 1, { mark: "favorite" }));
    expect(finaleParam(all)).toBe("1,2,3,4");
    expect(finaleParam(all.slice(0, 3))).toBe("1,2,3");
  });
});

describe("toggleCompared", () => {
  test("ein Favorit kommt dazu oder fällt weg, die Liste bleibt aufsteigend", () => {
    expect(toggleCompared([3, 11], 5)).toEqual([3, 5, 11]);
    expect(toggleCompared([3, 5, 11], 5)).toEqual([3, 11]);
  });

  test("zwei bleiben mindestens, vier höchstens", () => {
    expect(toggleCompared([3, 11], 3)).toEqual([3, 11]);
    expect(toggleCompared([1, 2, 3, 4], 9)).toEqual([1, 2, 3, 4]);
  });
});
