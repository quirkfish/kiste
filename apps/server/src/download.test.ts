import { describe, expect, test } from "vitest";
import { parseRange } from "./download.ts";

describe("parseRange", () => {
  test.each([
    [undefined, 10, undefined],
    ["bytes=0-3", 10, { start: 0, end: 3 }],
    ["bytes=4-", 10, { start: 4, end: 9 }],
    ["bytes=-3", 10, { start: 7, end: 9 }],
    ["bytes=-30", 10, { start: 0, end: 9 }],
    ["bytes=5-100", 10, { start: 5, end: 9 }],
    ["bytes=10-", 10, null],
    ["bytes=5-2", 10, null],
    ["bytes=-0", 10, null],
    ["bytes=0-1,4-5", 10, undefined],
    ["items=0-1", 10, undefined],
    ["bytes=-", 10, undefined],
  ] as const)("%s bei %i Bytes → %j", (header, size, expected) => {
    expect(parseRange(header, size)).toEqual(expected);
  });
});
