import { expect, test } from "vitest";
import { compareSearch, parseCompareSearch } from "@/lib/asset-compare";

test("a and b from the address, as number or text", () => {
  expect(parseCompareSearch({ a: 3, b: 5 })).toEqual({ a: 3, b: 5 });
  expect(parseCompareSearch({ a: "3", b: "05" })).toEqual({ a: 3, b: 5 });
  // The order stays as it is in the address: the left side is what the link says.
  expect(parseCompareSearch({ a: 5, b: 3 })).toEqual({ a: 5, b: 3 });
});

test("invalid values are dropped, the key stays (router merge)", () => {
  for (const raw of [0, -1, 1.5, "abc", "", true, null, [1], {}, undefined]) {
    // `toStrictEqual`: both keys must be in the result with the value `undefined`.
    expect(parseCompareSearch({ a: raw, b: raw }), String(raw)).toStrictEqual({
      a: undefined,
      b: undefined,
    });
    expect(parseCompareSearch({ a: 2, b: raw })).toStrictEqual({ a: 2, b: undefined });
    expect(parseCompareSearch({ a: raw, b: 2 })).toStrictEqual({ a: undefined, b: 2 });
  }
  expect(parseCompareSearch({})).toStrictEqual({ a: undefined, b: undefined });
});

test("the same version twice is no comparison: b is dropped", () => {
  expect(parseCompareSearch({ a: 3, b: 3 })).toStrictEqual({ a: 3, b: undefined });
  expect(parseCompareSearch({ a: "3", b: 3 })).toStrictEqual({ a: 3, b: undefined });
  // Two invalid values are not "equal", just both empty.
  expect(parseCompareSearch({ a: "x", b: "x" })).toStrictEqual({ a: undefined, b: undefined });
});

test("two picked versions: the older on the left, the newer on the right, in any picking order", () => {
  expect(compareSearch(3, 5)).toEqual({ a: 3, b: 5 });
  expect(compareSearch(5, 3)).toEqual({ a: 3, b: 5 });
});
