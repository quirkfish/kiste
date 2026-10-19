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

/** Alles, was `highlightLines` meldet, zeilenweise. */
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
 * Eine Uhr, die bei jedem Ablesen `step` Millisekunden weiterläuft. Mit großem Schritt ist jeder Zeitabschnitt sofort
 * überschritten: Ein Durchgang ist genau ein Block, und jeder Block geht für sich an `onChunk`.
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

test("färbt eine Godot-Szene: Schlüsselwörter und Zeichenketten bekommen Farben beider Themes", async () => {
  const lines = [
    `[gd_scene load_steps=2 format=3 uid="uid://b6k1x"]`,
    "",
    `[node name="Player" type="CharacterBody3D"]`,
  ];
  const [chunk] = await highlight(lines, "gdresource");

  expect(chunk).toBeDefined();
  expect(chunk?.map(textOf)).toEqual(lines); // keine Zeichen gehen verloren
  const keyword = chunk?.[0]?.find((token) => token.text === "gd_scene");
  expect(light(keyword)).toBe("#D73A49");
  expect(dark(keyword)).toBe("#F97583");
  // Textfarbe und Zeichenkette unterscheiden sich.
  const string = chunk?.[0]?.find((token) => token.text === `"uid://b6k1x"`);
  expect(light(string)).toBeDefined();
  expect(light(string)).not.toBe(light(keyword));
  expect(chunk?.[1]).toEqual([]); // leere Zeile
});

test("jede unterstützte Sprache lädt ihre Grammatik und färbt", async () => {
  const samples: Record<Highlightable, string[]> = {
    markdown: ["# Titel", "Text mit `Code`"],
    json: [`{"a": [1, true, null, "x"]}`],
    yaml: ["key: value # Kommentar", "list:", "  - 1"],
    gdresource: [`[node name="A" type="Node"]`],
    gdscript: ["extends Node", "func _ready() -> void:", '\tprint("hi")'],
    xml: [`<root a="1"><!-- c --></root>`],
    csv: ["a,b,c", `1,"zwei, drei",4`],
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

test("die Grammatik läuft über die Blöcke hinweg weiter: ein langer Codeblock bleibt ein Codeblock", async () => {
  fakeClock(); // jeder Block für sich
  // Mehr Zeilen als in einen Block passen; die `#`-Zeilen im Block sind keine Überschriften.
  const inside = Array.from({ length: 500 }, () => "# keine Überschrift");
  const lines = ["# Titel", "```", ...inside, "```", "# Titel"];
  const chunks = await highlight(lines, "markdown");
  expect(chunks.length).toBeGreaterThan(1);
  const all = chunks.flat();

  expect(all.map(textOf)).toEqual(lines);
  const styleOf = (n: number) => JSON.stringify(all[n]);
  // Zeile 2 und Zeile 400 stehen im Block, die eine im ersten, die andere in einem späteren Block.
  expect(styleOf(400)).toBe(styleOf(2));
  // Der Titel außerhalb des Blocks sieht anders aus.
  expect(styleOf(0)).not.toBe(styleOf(2));
  expect(styleOf(lines.length - 1)).toBe(styleOf(0));
});

test("ein Block hat höchstens BATCH_LINES Zeilen und BATCH_CHARS Zeichen, mindestens aber eine Zeile", async () => {
  fakeClock();

  // Kurze Zeilen: die Zeilenzahl begrenzt den Block.
  const short = await highlight(
    Array.from({ length: 300 }, () => "a: 1"),
    "yaml",
  );
  expect(short.map((chunk) => chunk.length)).toEqual([50, 50, 50, 50, 50, 50]);
  expect(BATCH_LINES).toBe(50);

  // Lange Zeilen (knapp unter der Grenze für Zeilen ohne Farbe): die Zeichenzahl begrenzt den Block. 900 Zeichen
  // sind nach dem Tokenisieren teuer (bei YAML mehrere Millisekunden je Zeile), mehr als zwei passen nicht hinein.
  const long = `key: ${"word ".repeat(178)}`; // 895 Zeichen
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

test("Zeilen ab MAX_LINE_LENGTH kosten kein Zeichenbudget: Davon passen so viele in einen Block wie BATCH_LINES erlaubt", async () => {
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

test("ein Durchgang endet, sobald seine Zeit verbraucht ist, und gibt dann die Hand ab", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `key${i}: ${i}`); // acht Blöcke
  /** Wie oft die Oberfläche zum Zug kam (`setTimeout`), wenn jedes Ablesen der Uhr `step` ms kostet. */
  async function yields(step: number) {
    vi.restoreAllMocks();
    fakeClock(step);
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const chunks = await highlight(lines, "yaml");
    expect(chunks.flat().map(textOf)).toEqual(lines);
    return timeout.mock.calls.length;
  }

  // Die Uhr steht: Der Abschnitt ist nie um, alle Blöcke laufen am Stück.
  expect(await yields(0)).toBeLessThanOrEqual(2);
  // Jeder Block überschreitet den Abschnitt: nach jedem Block kommt die Oberfläche zum Zug.
  expect(await yields(20)).toBeGreaterThanOrEqual(8);
});

test("benachbarte Token gleicher Farbe sind eins: weniger Elemente im Dokument", async () => {
  const [chunk] = await highlight([`{"a": 1}`], "json");
  const line = chunk?.[0] ?? [];
  for (let i = 1; i < line.length; i++) {
    expect(line[i]?.style, `Token ${i}`).not.toBe(line[i - 1]?.style);
  }
});

test("Zeilen ab MAX_LINE_LENGTH bleiben ohne Farbe, die Auswertung dauert sie zu lang; knapp darunter werden sie gefärbt", async () => {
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

test("ein Abbruch hält das Einfärben an", async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `key${i}: ${i}`);
  const controller = new AbortController();
  const chunks: TokenLine[][] = [];
  await highlightLines(
    lines,
    "yaml",
    (chunk) => {
      chunks.push(chunk);
      controller.abort(); // nach dem ersten Stück
    },
    controller.signal,
  );
  expect(chunks).toHaveLength(1);

  // Schon vorher abgebrochen: gar nichts.
  const none: TokenLine[][] = [];
  const aborted = new AbortController();
  aborted.abort();
  await highlightLines(lines, "yaml", (chunk) => none.push(chunk), aborted.signal);
  expect(none).toEqual([]);
});
