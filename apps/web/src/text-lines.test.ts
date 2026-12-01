import { ANCHOR_QUOTE_MAX_LENGTH, AnchorSchema } from "@kiste/core/anchors";
import { expect, test } from "vitest";
import {
  linesAnchor,
  MAX_LINES,
  prepareText,
  QUOTE_MAX_LENGTH,
  quoteOf,
  reindentJson,
  selectLine,
  splitLines,
} from "@/lib/text-lines";

/** What `JSON.stringify` would make of the value: the yardstick for the layout (for values without big numbers). */
const stringified = (json: string) => JSON.stringify(JSON.parse(json), null, 2);

test("reindentJson: single-line JSON looks like JSON.stringify(…, null, 2)", () => {
  for (const json of [
    `{"a":1,"b":[1,2,{"c":null}],"d":"x, y: {z}","e":[],"f":{}}`,
    `[1,2,3]`,
    `[]`,
    `{}`,
    `[[1,[2]],[],[[]],{}]`,
    `{"q":"say \\"hi\\", ok","t":"back\\\\","u":"tab\\tnewline\\n"}`,
    `[ -1.5 ,  0.1, true , false,null ]`,
    `  {  "a" : { "b" : { "c" : [ ] } } }  `,
    `{"a":1}\n`,
    `{"ä":"ö€😀"}`, // non-ASCII on purpose
  ]) {
    expect(reindentJson(json), json).toBe(stringified(json));
  }
});

test("reindentJson: indents the text instead of rewriting the value: numbers, order and duplicate keys stay", () => {
  const out = reindentJson(
    `{"seed":12345678901234567890,"b":1.50,"a":2,"2":3,"1":4,"a":5,"big":1E400,"s":"\\/ \\u0041"}`,
  );
  expect(out).toBe(
    [
      "{",
      `  "seed": 12345678901234567890,`,
      `  "b": 1.50,`,
      `  "a": 2,`,
      `  "2": 3,`,
      `  "1": 4,`,
      `  "a": 5,`,
      `  "big": 1E400,`,
      `  "s": "\\/ \\u0041"`,
      "}",
    ].join("\n"),
  );
  // JSON.stringify(JSON.parse(…)) would turn it into 12345678901234567000, sort "1" before "2" and lose the first "a".
  expect(stringified(`{"seed":12345678901234567890}`)).toContain("12345678901234567000");
});

test("reindentJson: anything that is not single-line JSON stays unchanged (undefined)", () => {
  for (const text of [
    "",
    "   ",
    "not json",
    `{"a":}`,
    `{"a":1,}`,
    `{"a":[1,2`, // truncated
    `{'a':1}`,
    `{"a":1} {"b":2}`,
    `"just a string"`,
    "123",
    "true",
    // Multi-line: the author indented it the way they wanted.
    `{\n    "a": 1\n}`,
    `{"a":1}\n{"b":2}`,
    `[1,\r\n2]`,
  ]) {
    expect(reindentJson(text), JSON.stringify(text)).toBeUndefined();
  }
});

test("reindentJson: a megabyte in one string and deep nesting are no problem", () => {
  const big = "a".repeat(1024 * 1024);
  expect(reindentJson(`{"s":"${big}"}`)).toBe(`{\n  "s": "${big}"\n}`);

  // Beyond 32 levels it stops indenting further; otherwise the output would grow quadratically.
  const deep = reindentJson(`${"[".repeat(3000)}1${"]".repeat(3000)}`);
  expect(deep).toBeDefined();
  const lines = (deep ?? "").split("\n");
  expect(lines).toHaveLength(6001);
  expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(65);
});

test("splitLines: recognises LF, CRLF and CR; a trailing line break starts no further line", () => {
  expect(splitLines("a\nb\r\nc\rd")).toEqual({ lines: ["a", "b", "c", "d"], more: false });
  expect(splitLines("a\nb\n")).toEqual({ lines: ["a", "b"], more: false });
  expect(splitLines("a\n\n")).toEqual({ lines: ["a", ""], more: false });
  expect(splitLines("\n")).toEqual({ lines: [""], more: false });
  expect(splitLines("")).toEqual({ lines: [], more: false });
  expect(splitLines("single")).toEqual({ lines: ["single"], more: false });
});

test("splitLines: at most `max` lines; `more` says whether some are missing", () => {
  expect(splitLines("a\nb\nc\nd", 3)).toEqual({ lines: ["a", "b", "c"], more: true });
  expect(splitLines("a\nb\nc\nd\n", 3)).toEqual({ lines: ["a", "b", "c"], more: true });
  // Exactly as many lines as allowed: nothing is missing.
  expect(splitLines("a\nb\nc", 3)).toEqual({ lines: ["a", "b", "c"], more: false });
  expect(splitLines("a\nb\nc\n", 3)).toEqual({ lines: ["a", "b", "c"], more: false });
});

test("splitLines: a million line breaks give at most MAX_LINES lines", () => {
  const { lines, more } = splitLines("\n".repeat(1_000_000));
  expect(lines).toHaveLength(MAX_LINES);
  expect(more).toBe(true);
});

test("prepareText: JSON is indented, other text stays as it is", () => {
  const json = prepareText(`{"a":[1,2]}`, "json");
  expect(json.lines).toEqual(["{", `  "a": [`, "    1,", "    2", "  ]", "}"]);
  expect(json.text).toBe(json.lines.join("\n"));
  expect(json.more).toBe(false);

  // Invalid JSON stays as it is; so does text that only looks like JSON.
  expect(prepareText(`{"a":}`, "json").lines).toEqual([`{"a":}`]);
  expect(prepareText(`{"a":1}`, "markdown").lines).toEqual([`{"a":1}`]);
  expect(prepareText(`{"a":1}`, "plaintext").text).toBe(`{"a":1}`);
});

test("line numbers: a click selects the line, the same one again clears it, another one selects anew", () => {
  const one = selectLine(undefined, 12, false);
  expect(one).toEqual({ anchor: 12, from: 12, to: 12 });
  expect(selectLine(one, 12, false)).toBeUndefined();
  expect(selectLine(one, 7, false)).toEqual({ anchor: 7, from: 7, to: 7 });
});

test("line numbers: shift-click spans a range from the first selected line, downwards and upwards", () => {
  const start = selectLine(undefined, 12, false);
  const down = selectLine(start, 14, true);
  expect(down).toEqual({ anchor: 12, from: 12, to: 14 });
  // The anchor stays where it was: shift-clicking past it flips the range.
  expect(selectLine(down, 9, true)).toEqual({ anchor: 12, from: 9, to: 12 });
  expect(selectLine(down, 12, true)).toEqual({ anchor: 12, from: 12, to: 12 });
  // Without a selection shift-click is a plain click; a click without shift on a range selects anew.
  expect(selectLine(undefined, 5, true)).toEqual({ anchor: 5, from: 5, to: 5 });
  expect(selectLine(down, 20, false)).toEqual({ anchor: 20, from: 20, to: 20 });
});

const SOURCE = ["", "func _ready():", "\tvar hull = 1", "", "\tprint(hull)", "  ", "end"];

test("the quote is the selected text without blank lines before and after, with indentation", () => {
  expect(quoteOf(SOURCE, 2, 2)).toBe("func _ready():");
  expect(quoteOf(SOURCE, 2, 5)).toBe("func _ready():\n\tvar hull = 1\n\n\tprint(hull)");
  // Blank edges are dropped, the first line keeps its indentation.
  expect(quoteOf(SOURCE, 3, 6)).toBe("\tvar hull = 1\n\n\tprint(hull)");
  expect(quoteOf(SOURCE, 1, 1)).toBeUndefined();
  expect(quoteOf(SOURCE, 6, 6)).toBeUndefined();
  // Past the end there is nothing to quote.
  expect(quoteOf(SOURCE, 20, 22)).toBeUndefined();
});

test("the quote is as long as the server accepts: longer text is shortened and ends in …", () => {
  expect(QUOTE_MAX_LENGTH).toBe(ANCHOR_QUOTE_MAX_LENGTH);
  const quote = quoteOf(["x".repeat(2000)], 1, 1) ?? "";
  expect(quote).toHaveLength(QUOTE_MAX_LENGTH);
  expect(quote.endsWith("…")).toBe(true);
  expect(quoteOf(["x".repeat(QUOTE_MAX_LENGTH)], 1, 1)).toBe("x".repeat(QUOTE_MAX_LENGTH));
});

test("the anchor has `to` only for several lines and `quote` only when text is selected; the server accepts it", () => {
  const single = linesAnchor(SOURCE, { from: 2, to: 2 });
  expect(single).toEqual({ kind: "lines", from: 2, quote: "func _ready():" });
  expect(linesAnchor(SOURCE, { from: 3, to: 5 })).toEqual({
    kind: "lines",
    from: 3,
    to: 5,
    quote: "\tvar hull = 1\n\n\tprint(hull)",
  });
  // Only blank lines: no quote (`quote` must not be empty).
  expect(linesAnchor(SOURCE, { from: 4, to: 4 })).toEqual({ kind: "lines", from: 4 });
  for (const range of [
    { from: 1, to: 1 },
    { from: 2, to: 2 },
    { from: 2, to: 7 },
    { from: 4, to: 6 },
  ]) {
    expect(AnchorSchema.safeParse(linesAnchor(SOURCE, range)).success, JSON.stringify(range)).toBe(
      true,
    );
  }
  expect(AnchorSchema.safeParse(linesAnchor(["y".repeat(5000)], { from: 1, to: 1 })).success).toBe(
    true,
  );
});
