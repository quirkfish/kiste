import { expect, test } from "vitest";
import {
  parseVersionNumber,
  parseVersionSearch,
  shownTab,
  versionSearch,
} from "@/lib/asset-version";

const NONE = { v: undefined, tab: undefined, thread: undefined };

test("version number from the address; invalid values are dropped, the key stays", () => {
  expect(parseVersionSearch({ v: 3 })).toEqual({ v: 3 });
  expect(parseVersionSearch({ v: "3" })).toEqual({ v: 3 });
  expect(parseVersionSearch({ v: "03" })).toEqual({ v: 3 });
  for (const v of [0, -1, 1.5, "abc", "", true, null, [1], {}, undefined]) {
    // `toStrictEqual`: every key must be in the result with the value `undefined` (router merge).
    expect(parseVersionSearch({ v })).toStrictEqual(NONE);
  }
  expect(parseVersionSearch({})).toStrictEqual(NONE);
});

test("tab from the address: versions and comments; details is the default, unknown values are dropped", () => {
  expect(parseVersionSearch({ tab: "versions" }).tab).toBe("versions");
  expect(parseVersionSearch({ tab: "comments", v: 2 })).toEqual({ ...NONE, v: 2, tab: "comments" });
  for (const tab of ["details", "Details", "files", "", 1, null, ["comments"]]) {
    expect(parseVersionSearch({ tab }).tab, String(tab)).toBeUndefined();
  }
});

test("thread from the address: an ID, nothing else; it opens “Comments”, even over another tab", () => {
  expect(parseVersionSearch({ thread: "0193a7c2-1f00-7000-8000-000000000001" }).thread).toBe(
    "0193a7c2-1f00-7000-8000-000000000001",
  );
  for (const thread of ["", "a b", "<x>", "x".repeat(65), 7, null]) {
    expect(parseVersionSearch({ thread }).thread, String(thread)).toBeUndefined();
  }
  expect(shownTab({})).toBe("details");
  expect(shownTab({ thread: "c1" })).toBe("comments");
  expect(shownTab({ tab: "versions", thread: "c1" })).toBe("comments");
  expect(shownTab({ tab: "versions" })).toBe("versions");
});

test("version switch: the shown tab stays and is then in the address, the thread is dropped", () => {
  expect(versionSearch({ v: 2, thread: "c1" }, 1)).toEqual({
    v: 1,
    tab: "comments",
    thread: undefined,
  });
  expect(versionSearch({ tab: "versions" }, 3)).toEqual({
    v: 3,
    tab: "versions",
    thread: undefined,
  });
  expect(versionSearch({}, 3)).toEqual({ v: 3, tab: undefined, thread: undefined });
});

test("version number: integers from 1 as a number or digit string, nothing else", () => {
  expect(parseVersionNumber(7)).toBe(7);
  expect(parseVersionNumber("007")).toBe(7);
  // Notations that `Number()` would read as a number are not version numbers.
  for (const raw of ["0x10", "1e1", "+3", " 3", "3 ", "3.0", "-2", "Infinity", "9".repeat(20)]) {
    expect(parseVersionNumber(raw), String(raw)).toBeUndefined();
  }
  expect(parseVersionNumber(Number.NaN)).toBeUndefined();
  expect(parseVersionNumber(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
});
