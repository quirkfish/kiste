import { expect, test } from "vitest";
import { MAX_LINES, prepareText, reindentJson, splitLines } from "@/lib/text-lines";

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
