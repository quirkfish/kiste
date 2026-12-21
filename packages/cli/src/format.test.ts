import type { Anchor } from "@kiste/core/anchors";
import { describe, expect, test } from "vitest";
import {
  describeAnchor,
  escapeControl,
  escapeJsonText,
  excerpt,
  formatAnchor,
  formatSize,
  formatTime,
  plain,
  renderTable,
  shortHash,
} from "./format.ts";

describe("renderTable", () => {
  test("columns left-aligned and aligned, the last one runs free, no trailing whitespace", () => {
    expect(
      renderTable(
        ["REF", "N", "NAME"],
        [
          ["a/b", "10", "Short"],
          ["long/longer-name", "2", ""],
        ],
      ),
    ).toBe(
      ["REF               N   NAME", "a/b               10  Short", "long/longer-name  2"].join(
        "\n",
      ),
    );
  });

  test("cells are single-line and without control characters", () => {
    // Line break, ESC and BEL become spaces.
    expect(renderTable(["A", "B"], [["x\ny", "\u001b[31mred\u0007"]])).toBe(
      "A    B\nx y   [31mred",
    );
  });

  test("a note is indented below its row, an empty or missing one is not; it makes no column wider", () => {
    const rows = [
      ["a", "One"],
      ["b", "Two"],
      ["c", "Three"],
    ];
    expect(renderTable(["R", "NAME"], rows, ["a very long text\nover two lines", ""])).toBe(
      ["R  NAME", "a  One", "  a very long text over two lines", "b  Two", "c  Three"].join("\n"),
    );
    expect(renderTable(["R", "NAME"], rows)).toBe(
      ["R  NAME", "a  One", "b  Two", "c  Three"].join("\n"),
    );
  });
});

test.each([
  [0, "0 B"],
  [5, "5 B"],
  [1023, "1023 B"],
  [1024, "1.0 KB"],
  [1536, "1.5 KB"],
  [1234567, "1.2 MB"],
  [52_428_800, "50 MB"],
  [5 * 1024 ** 3, "5.0 GB"],
])("formatSize(%i) is %s", (bytes, expected) => {
  expect(formatSize(bytes)).toBe(expected);
});

test("plain and excerpt remove control characters and shorten with …", () => {
  expect(plain("a\u001b[2Jb\nc\u0000d")).toBe("a [2Jb c d");
  expect(excerpt("  lots   of space\n\nand lines  ", 100)).toBe("lots of space and lines");
  expect(excerpt("abcdefghij", 5)).toBe("abcd…");
  expect(excerpt("abcde", 5)).toBe("abcde");
});

test("formatTime cuts to minutes (UTC), shortHash to twelve digits", () => {
  expect(formatTime("2026-10-19T12:34:56.789Z")).toBe("2026-10-19 12:34");
  expect(shortHash("0123456789abcdef0123")).toBe("0123456789ab");
});

test("plain also turns direction, zero-width and tag characters into spaces", () => {
  expect(plain("a\u202eb\u200bc\u2028d\u2066e\ufefff\u{e0041}g")).toBe("a b c d e f g");
});

test.each([
  ["a\u001bb", false, "a\\x1bb"],
  ["a\nb", false, "a\\nb"],
  ["a\nb", true, "a\nb"],
  ["a\tb", false, "a\tb"],
  ["a\rb", true, "a\\rb"],
  ["a\u009bb", true, "a\\x9bb"],
  ["a\u202eb", true, "a\\u202eb"],
  ["a\u{e0041}b", true, "a\\u{e0041}b"],
  ["Ünïcode ✓ 日本語 😀", true, "Ünïcode ✓ 日本語 😀"],
])("escapeControl(%j, keepLines %s) is %j", (text, keepLines, expected) => {
  expect(escapeControl(text, keepLines)).toBe(expected);
});

test("escapeJsonText replaces only the hiding characters, also outside the basic plane, and does not change the value", () => {
  const value = { a: "x\u009by\u202ez\u{e0041}😀é" };
  const text = escapeJsonText(JSON.stringify(value, null, 2));
  expect(text).toContain("x\\u009by\\u202ez\\udb40\\udc41😀é");
  expect(JSON.parse(text)).toEqual(value);
});

// Invisible, filler and look-alike-space characters (#26): none may reach the reader raw, neither in a table, nor as
// text for humans, nor in JSON.
const INVISIBLE: [number, number][] = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];
const invisible = INVISIBLE.flatMap(([from, to]) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i),
);

test.each(invisible.map((code) => [code.toString(16).padStart(4, "0"), code]))(
  "U+%s is visible in every kind of output",
  (_, code) => {
    const char = String.fromCodePoint(code);
    const hex = code.toString(16);
    const escaped =
      code <= 0xff ? `\\x${hex}` : code <= 0xffff ? `\\u${hex.padStart(4, "0")}` : `\\u{${hex}}`;
    expect(escapeControl(`a${char}b`, true)).toBe(`a${escaped}b`);
    expect(plain(`a${char}b`)).toBe("a b");
    const json = escapeJsonText(JSON.stringify({ name: `a${char}b` }));
    expect(json).not.toContain(char);
    expect(JSON.parse(json)).toEqual({ name: `a${char}b` });
  },
);

test("visible text, accents, CJK, Hangul syllables and emoji stay as they are", () => {
  const text = "Ünïcode ✓ 日本語 한국어 😀 ⠁";
  expect(escapeControl(text, true)).toBe(text);
  expect(plain(text)).toBe(text);
});

describe("formatAnchor and describeAnchor: where a comment points", () => {
  const point: Anchor = { kind: "point", x: 0.61, y: 0.56 };

  test("point in an image: normalised, with pixels only if the server knows them", () => {
    expect(formatAnchor(point)).toBe("x 0.61 · y 0.56");
    expect(describeAnchor(point, { x: 624, y: 573 })).toBe("x 0.61 · y 0.56 (px 624/573)");
    expect(describeAnchor(point, null)).toBe("x 0.61 · y 0.56");
    // For video the time is added.
    expect(formatAnchor({ kind: "point", x: 0.5, y: 0.25, t: 12.5 })).toBe(
      "x 0.5 · y 0.25 · t 0:12.5",
    );
  });

  test("numbers: at most three decimals, no superfluous zeros, with a dot (like the input of --at)", () => {
    expect(formatAnchor({ kind: "point", x: 0.609375, y: 1 })).toBe("x 0.609 · y 1");
    expect(formatAnchor({ kind: "point", x: 0, y: 0.5 })).toBe("x 0 · y 0.5");
    expect(formatAnchor({ kind: "point", x: 0.0004, y: 0.9996 })).toBe("x 0 · y 1");
  });

  test("rectangle: dimensions normalised, the pixels with position and size", () => {
    const rect: Anchor = { kind: "rect", x: 0.1, y: 0.2, w: 0.3, h: 0.15 };
    expect(formatAnchor(rect)).toBe("x 0.1 · y 0.2 · w 0.3 · h 0.15");
    expect(describeAnchor(rect, { x: 100, y: 200, w: 300, h: 150 })).toBe(
      "x 0.1 · y 0.2 · w 0.3 · h 0.15 (px 100/200, 300×150)",
    );
  });

  test.each([
    [{ from: 42, to: 48 }, "0:42-0:48"],
    [{ from: 42 }, "0:42"],
    [{ from: 0, to: 5 }, "0:00-0:05"],
    [{ from: 42.5, to: 61.25 }, "0:42.5-1:01.25"],
    [{ from: 3723, to: 3725 }, "1:02:03-1:02:05"],
    [{ from: 59.999, to: 600 }, "1:00-10:00"],
  ])("time %j is %s (m:ss, as the input of --at-time reads it)", (range, expected) => {
    expect(formatAnchor({ kind: "time", ...range })).toBe(expected);
  });

  test("lines: a range, a single line; the quote only in describeAnchor, on one line and shortened", () => {
    expect(formatAnchor({ kind: "lines", from: 12, to: 14 })).toBe("lines 12-14");
    expect(formatAnchor({ kind: "lines", from: 12 })).toBe("line 12");
    expect(formatAnchor({ kind: "lines", from: 12, to: 12 })).toBe("line 12");
    const quoted: Anchor = { kind: "lines", from: 12, to: 14, quote: "const x = 1;\n  return x;" };
    expect(formatAnchor(quoted)).toBe("lines 12-14");
    expect(describeAnchor(quoted, null)).toBe("lines 12-14: “const x = 1; return x;”");
    const long = { ...quoted, quote: `${"a".repeat(100)}` } satisfies Anchor;
    expect(describeAnchor(long, null)).toBe(`lines 12-14: “${"a".repeat(79)}…”`);
  });

  test("3D: node and position in metres, with an ASCII minus; without a node only the position", () => {
    const camera = { position: [0, 1, 5], target: [0, 0, 0], fov: 50 };
    expect(
      formatAnchor({
        kind: "surface",
        position: [1.24, 0.31, -0.4],
        node: "Hull_Aft",
        camera,
      }),
    ).toBe("node Hull_Aft · x 1.24 y 0.31 z -0.4 m");
    expect(formatAnchor({ kind: "surface", position: [1.2346, 0, -0.0004], camera })).toBe(
      "x 1.235 y 0 z 0 m",
    );
  });

  test("on: the rendition the anchor refers to", () => {
    expect(formatAnchor({ ...point, on: "thumb-1024" })).toBe("x 0.61 · y 0.56 (on thumb-1024)");
  });

  test("free texts (quote, node, rendition) are single-line and without control characters", () => {
    const camera = { position: [0, 0, 1], target: [0, 0, 0], fov: 50 };
    const surface: Anchor = {
      kind: "surface",
      position: [0, 0, 0],
      node: "Hull\u001b[2J\nFake",
      camera,
      on: "a\u202eb",
    };
    expect(formatAnchor(surface)).toBe("node Hull [2J Fake · x 0 y 0 z 0 m (on a b)");
    const lines: Anchor = { kind: "lines", from: 1, quote: "x\u001b[31my\nz" };
    expect(describeAnchor(lines, null)).toBe("line 1: “x [31my z”");
  });
});
