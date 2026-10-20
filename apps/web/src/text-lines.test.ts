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

/** Was `JSON.stringify` aus dem Wert machte: der Maßstab für die Gestalt (bei Werten ohne große Zahlen). */
const stringified = (json: string) => JSON.stringify(JSON.parse(json), null, 2);

test("reindentJson: einzeiliges JSON sieht aus wie JSON.stringify(…, null, 2)", () => {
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
    `{"ä":"ö€😀"}`,
  ]) {
    expect(reindentJson(json), json).toBe(stringified(json));
  }
});

test("reindentJson: rückt den Text ein, statt den Wert neu zu schreiben: Zahlen, Reihenfolge und doppelte Schlüssel bleiben", () => {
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
  // JSON.stringify(JSON.parse(…)) machte daraus 12345678901234567000, sortierte "1" vor "2" und verlor das erste "a".
  expect(stringified(`{"seed":12345678901234567890}`)).toContain("12345678901234567000");
});

test("reindentJson: was kein einzeiliges JSON ist, bleibt unverändert (undefined)", () => {
  for (const text of [
    "",
    "   ",
    "not json",
    `{"a":}`,
    `{"a":1,}`,
    `{"a":[1,2`, // abgeschnitten
    `{'a':1}`,
    `{"a":1} {"b":2}`,
    `"just a string"`,
    "123",
    "true",
    // Mehrzeilig: Der Verfasser hat es so eingerückt, wie er es wollte.
    `{\n    "a": 1\n}`,
    `{"a":1}\n{"b":2}`,
    `[1,\r\n2]`,
  ]) {
    expect(reindentJson(text), JSON.stringify(text)).toBeUndefined();
  }
});

test("reindentJson: ein Megabyte in einer Zeichenkette und tiefe Verschachtelung sind kein Problem", () => {
  const big = "a".repeat(1024 * 1024);
  expect(reindentJson(`{"s":"${big}"}`)).toBe(`{\n  "s": "${big}"\n}`);

  // Tiefer als 32 Ebenen rückt es nicht weiter ein; sonst wüchse die Ausgabe quadratisch.
  const deep = reindentJson(`${"[".repeat(3000)}1${"]".repeat(3000)}`);
  expect(deep).toBeDefined();
  const lines = (deep ?? "").split("\n");
  expect(lines).toHaveLength(6001);
  expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(65);
});

test("splitLines: erkennt LF, CRLF und CR; ein Zeilenende am Schluss beginnt keine weitere Zeile", () => {
  expect(splitLines("a\nb\r\nc\rd")).toEqual({ lines: ["a", "b", "c", "d"], more: false });
  expect(splitLines("a\nb\n")).toEqual({ lines: ["a", "b"], more: false });
  expect(splitLines("a\n\n")).toEqual({ lines: ["a", ""], more: false });
  expect(splitLines("\n")).toEqual({ lines: [""], more: false });
  expect(splitLines("")).toEqual({ lines: [], more: false });
  expect(splitLines("single")).toEqual({ lines: ["single"], more: false });
});

test("splitLines: höchstens `max` Zeilen; `more` sagt, ob welche fehlen", () => {
  expect(splitLines("a\nb\nc\nd", 3)).toEqual({ lines: ["a", "b", "c"], more: true });
  expect(splitLines("a\nb\nc\nd\n", 3)).toEqual({ lines: ["a", "b", "c"], more: true });
  // Genau so viele Zeilen wie erlaubt: nichts fehlt.
  expect(splitLines("a\nb\nc", 3)).toEqual({ lines: ["a", "b", "c"], more: false });
  expect(splitLines("a\nb\nc\n", 3)).toEqual({ lines: ["a", "b", "c"], more: false });
});

test("splitLines: eine Million Zeilenumbrüche ergeben höchstens MAX_LINES Zeilen", () => {
  const { lines, more } = splitLines("\n".repeat(1_000_000));
  expect(lines).toHaveLength(MAX_LINES);
  expect(more).toBe(true);
});

test("prepareText: JSON wird eingerückt, anderer Text bleibt, wie er ist", () => {
  const json = prepareText(`{"a":[1,2]}`, "json");
  expect(json.lines).toEqual(["{", `  "a": [`, "    1,", "    2", "  ]", "}"]);
  expect(json.text).toBe(json.lines.join("\n"));
  expect(json.more).toBe(false);

  // Ungültiges JSON bleibt, wie es ist; dasselbe gilt für Text, der nur wie JSON aussieht.
  expect(prepareText(`{"a":}`, "json").lines).toEqual([`{"a":}`]);
  expect(prepareText(`{"a":1}`, "markdown").lines).toEqual([`{"a":1}`]);
  expect(prepareText(`{"a":1}`, "plaintext").text).toBe(`{"a":1}`);
});

test("Zeilennummern: ein Klick wählt die Zeile, derselbe noch einmal hebt auf, ein anderer wählt neu", () => {
  const one = selectLine(undefined, 12, false);
  expect(one).toEqual({ anchor: 12, from: 12, to: 12 });
  expect(selectLine(one, 12, false)).toBeUndefined();
  expect(selectLine(one, 7, false)).toEqual({ anchor: 7, from: 7, to: 7 });
});

test("Zeilennummern: Umschalt-Klick spannt von der zuerst gewählten Zeile einen Bereich auf, nach unten und nach oben", () => {
  const start = selectLine(undefined, 12, false);
  const down = selectLine(start, 14, true);
  expect(down).toEqual({ anchor: 12, from: 12, to: 14 });
  // Der Anfang bleibt, wo er war: Umschalt-Klick über ihn hinaus dreht den Bereich um.
  expect(selectLine(down, 9, true)).toEqual({ anchor: 12, from: 9, to: 12 });
  expect(selectLine(down, 12, true)).toEqual({ anchor: 12, from: 12, to: 12 });
  // Ohne Auswahl ist Umschalt-Klick ein gewöhnlicher Klick; ein Klick ohne Umschalt auf einen Bereich wählt neu.
  expect(selectLine(undefined, 5, true)).toEqual({ anchor: 5, from: 5, to: 5 });
  expect(selectLine(down, 20, false)).toEqual({ anchor: 20, from: 20, to: 20 });
});

const SOURCE = ["", "func _ready():", "\tvar hull = 1", "", "\tprint(hull)", "  ", "end"];

test("das Zitat ist der markierte Text ohne leere Zeilen davor und danach, mit Einrückung", () => {
  expect(quoteOf(SOURCE, 2, 2)).toBe("func _ready():");
  expect(quoteOf(SOURCE, 2, 5)).toBe("func _ready():\n\tvar hull = 1\n\n\tprint(hull)");
  // Leere Ränder fallen weg, die Einrückung der ersten Zeile bleibt.
  expect(quoteOf(SOURCE, 3, 6)).toBe("\tvar hull = 1\n\n\tprint(hull)");
  expect(quoteOf(SOURCE, 1, 1)).toBeUndefined();
  expect(quoteOf(SOURCE, 6, 6)).toBeUndefined();
  // Hinter dem Ende gibt es nichts zu zitieren.
  expect(quoteOf(SOURCE, 20, 22)).toBeUndefined();
});

test("das Zitat ist so lang wie der Server es annimmt: längerer Text wird gekürzt und endet auf …", () => {
  expect(QUOTE_MAX_LENGTH).toBe(ANCHOR_QUOTE_MAX_LENGTH);
  const quote = quoteOf(["x".repeat(2000)], 1, 1) ?? "";
  expect(quote).toHaveLength(QUOTE_MAX_LENGTH);
  expect(quote.endsWith("…")).toBe(true);
  expect(quoteOf(["x".repeat(QUOTE_MAX_LENGTH)], 1, 1)).toBe("x".repeat(QUOTE_MAX_LENGTH));
});

test("der Anker hat `to` nur bei mehreren Zeilen und `quote` nur, wenn Text markiert ist; der Server nimmt ihn an", () => {
  const single = linesAnchor(SOURCE, { from: 2, to: 2 });
  expect(single).toEqual({ kind: "lines", from: 2, quote: "func _ready():" });
  expect(linesAnchor(SOURCE, { from: 3, to: 5 })).toEqual({
    kind: "lines",
    from: 3,
    to: 5,
    quote: "\tvar hull = 1\n\n\tprint(hull)",
  });
  // Nur Leerzeilen: kein Zitat (`quote` darf nicht leer sein).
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
