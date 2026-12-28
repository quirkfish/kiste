import { afterEach, expect, test, vi } from "vitest";
import {
  BATCH_CHARS,
  BATCH_LINES,
  type Highlightable,
  highlightLines,
  MAX_LINE_LENGTH,
  type TokenLine,
} from "@/lib/highlight";

afterEach(() => vi.restoreAllMocks());

/** Everything `highlightLines` reports, line by line. */
async function highlight(
  lines: string[],
  language: Highlightable,
  signal = new AbortController().signal,
) {
  const chunks: TokenLine[][] = [];
  await highlightLines(lines, language, (chunk) => chunks.push(chunk), signal);
  return chunks;
}

/**
 * A clock that advances `step` milliseconds on every read. With a large step every time slice is exceeded at once:
 * a pass is exactly one batch, and each batch goes to `onChunk` on its own.
 */
const fakeClock = (step = 50) => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => {
    now += step;
    return now;
  });
};
const charsOf = (chunk: TokenLine[]) => chunk.reduce((sum, line) => sum + textOf(line).length, 0);

const textOf = (line: TokenLine) => line.map((token) => token.text).join("");
const light = (token: { style?: object } | undefined) =>
  (token?.style as Record<string, string> | undefined)?.["--shiki-light"];
const dark = (token: { style?: object } | undefined) =>
  (token?.style as Record<string, string> | undefined)?.["--shiki-dark"];

test("colors a Godot scene: keywords and strings get colors for both themes", async () => {
  const lines = [
    `[gd_scene load_steps=2 format=3 uid="uid://b6k1x"]`,
    "",
    `[node name="Player" type="CharacterBody3D"]`,
  ];
  const [chunk] = await highlight(lines, "gdresource");

  expect(chunk).toBeDefined();
  expect(chunk?.map(textOf)).toEqual(lines); // no characters are lost
  const keyword = chunk?.[0]?.find((token) => token.text === "gd_scene");
  expect(light(keyword)).toBe("#D73A49");
  expect(dark(keyword)).toBe("#F97583");
  // Text color and string color differ.
  const string = chunk?.[0]?.find((token) => token.text === `"uid://b6k1x"`);
  expect(light(string)).toBeDefined();
  expect(light(string)).not.toBe(light(keyword));
  expect(chunk?.[1]).toEqual([]); // empty line
});

test("a slow device colors the first line of a language completely, although its patterns are compiled first", async () => {
  // A fresh module: in this one the grammar may already be loaded and its patterns compiled.
  vi.resetModules();
  const fresh = await import("@/lib/highlight");
  // Every pattern takes 15 ms until the line has been tokenized once, then nothing.
  let now = 0;
  let reads = 0;
  vi.spyOn(Date, "now").mockImplementation(() => {
    if (reads++ < 12) now += 15;
    return now;
  });
  const chunks: TokenLine[][] = [];
  await fresh.highlightLines(
    [`[gd_scene load_steps=2 format=3 uid="uid://b6k1x"]`],
    "gdresource",
    (chunk) => chunks.push(chunk),
    new AbortController().signal,
  );
  const string = chunks[0]?.[0]?.find((token) => token.text === `"uid://b6k1x"`);
  expect(light(string)).toBeDefined();
});

test("every supported language loads its grammar and colors", async () => {
  const samples: Record<Highlightable, string[]> = {
    markdown: ["# Title", "Text with `code`"],
    json: [`{"a": [1, true, null, "x"]}`],
    yaml: ["key: value # comment", "list:", "  - 1"],
    gdresource: [`[node name="A" type="Node"]`],
    gdscript: ["extends Node", "func _ready() -> void:", '\tprint("hi")'],
    xml: [`<root a="1"><!-- c --></root>`],
    csv: ["a,b,c", `1,"two, three",4`],
  };
  for (const [language, lines] of Object.entries(samples) as [Highlightable, string[]][]) {
    const chunks = await highlight(lines, language);
    const all = chunks.flat();
    expect(all.map(textOf), language).toEqual(lines);
    expect(
      all.flat().some((token) => light(token) !== undefined),
      language,
    ).toBe(true);
  }
});

test("the grammar state carries across batches: a long code block stays a code block", async () => {
  fakeClock(); // each batch on its own
  // More lines than fit into one batch; the `#` lines inside the code block are not headings.
  const inside = Array.from({ length: 500 }, () => "# not a heading");
  const lines = ["# Title", "```", ...inside, "```", "# Title"];
  const chunks = await highlight(lines, "markdown");
  expect(chunks.length).toBeGreaterThan(1);
  const all = chunks.flat();

  expect(all.map(textOf)).toEqual(lines);
  const styleOf = (n: number) => JSON.stringify(all[n]);
  // Lines 2 and 400 are inside the code block, one in the first batch, the other in a later one.
  expect(styleOf(400)).toBe(styleOf(2));
  // The title outside the code block looks different.
  expect(styleOf(0)).not.toBe(styleOf(2));
  expect(styleOf(lines.length - 1)).toBe(styleOf(0));
});

test("a batch has at most BATCH_LINES lines and BATCH_CHARS characters, but at least one line", async () => {
  fakeClock();

  // Short lines: the line count limits the batch.
  const short = await highlight(
    Array.from({ length: 300 }, () => "a: 1"),
    "yaml",
  );
  expect(short.map((chunk) => chunk.length)).toEqual([50, 50, 50, 50, 50, 50]);
  expect(BATCH_LINES).toBe(50);

  // Long lines (just below the limit for uncolored lines): the character count limits the batch. 900 characters
  // are expensive to tokenize (several milliseconds per line for YAML), no more than two fit.
  const long = `key: ${"word ".repeat(178)}`; // 895 characters
  const dense = await highlight(
    Array.from({ length: 40 }, () => long),
    "yaml",
  );
  expect(dense.length).toBeGreaterThan(10);
  for (const chunk of dense) {
    expect(chunk.length).toBeGreaterThanOrEqual(1);
    expect(chunk.length).toBeLessThanOrEqual(2);
    expect(charsOf(chunk)).toBeLessThanOrEqual(BATCH_CHARS);
  }
});

test("lines from MAX_LINE_LENGTH on cost no character budget: as many fit into a batch as BATCH_LINES allows", async () => {
  fakeClock();
  const plain = "x".repeat(MAX_LINE_LENGTH);
  const chunks = await highlight(
    Array.from({ length: 120 }, () => `key: ${plain}`),
    "yaml",
  );
  expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 20]);
  expect(chunks.flat().every((line) => line.every((token) => token.style === undefined))).toBe(
    true,
  );
});

test("a pass ends as soon as its time is used up and then yields", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `key${i}: ${i}`); // eight batches
  /** How often the UI got a turn (`setTimeout`) when every clock read costs `step` ms. */
  async function yields(step: number) {
    vi.restoreAllMocks();
    fakeClock(step);
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const chunks = await highlight(lines, "yaml");
    expect(chunks.flat().map(textOf)).toEqual(lines);
    return timeout.mock.calls.length;
  }

  // The clock stands still: the slice never ends, all batches run in one go.
  expect(await yields(0)).toBeLessThanOrEqual(2);
  // Every batch exceeds the slice: the UI gets a turn after each batch.
  expect(await yields(20)).toBeGreaterThanOrEqual(8);
});

test("adjacent tokens of the same color are merged: fewer elements in the document", async () => {
  const [chunk] = await highlight([`{"a": 1}`], "json");
  const line = chunk?.[0] ?? [];
  for (let i = 1; i < line.length; i++) {
    expect(line[i]?.style, `Token ${i}`).not.toBe(line[i - 1]?.style);
  }
});

test("lines from MAX_LINE_LENGTH on stay uncolored because tokenizing takes too long; just below they are colored", async () => {
  const wrap = (length: number) => `{"a":"${"x".repeat(length - 8)}"}`;
  const limit = wrap(MAX_LINE_LENGTH);
  const below = wrap(MAX_LINE_LENGTH - 1);
  expect([limit.length, below.length]).toEqual([MAX_LINE_LENGTH, MAX_LINE_LENGTH - 1]);

  const [chunk] = await highlight([limit, below, `{"b": 1}`, wrap(MAX_LINE_LENGTH * 6)], "json");
  expect(chunk?.[0]).toEqual([{ text: limit, style: undefined }]);
  expect(chunk?.[1]?.some((token) => token.style !== undefined)).toBe(true);
  expect(chunk?.[2]?.some((token) => token.style !== undefined)).toBe(true);
  expect(chunk?.[3]).toEqual([{ text: wrap(MAX_LINE_LENGTH * 6), style: undefined }]);
});

test("an abort stops the coloring", async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `key${i}: ${i}`);
  const controller = new AbortController();
  const chunks: TokenLine[][] = [];
  await highlightLines(
    lines,
    "yaml",
    (chunk) => {
      chunks.push(chunk);
      controller.abort(); // after the first chunk
    },
    controller.signal,
  );
  expect(chunks).toHaveLength(1);

  // Aborted beforehand: nothing at all.
  const none: TokenLine[][] = [];
  const aborted = new AbortController();
  aborted.abort();
  await highlightLines(lines, "yaml", (chunk) => none.push(chunk), aborted.signal);
  expect(none).toEqual([]);
});
