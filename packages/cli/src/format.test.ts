import { describe, expect, test } from "vitest";
import {
  escapeControl,
  escapeJsonText,
  excerpt,
  formatSize,
  formatTime,
  plain,
  renderTable,
  shortHash,
} from "./format.ts";

describe("renderTable", () => {
  test("Spalten linksbündig und ausgerichtet, die letzte läuft frei, kein Leerraum am Zeilenende", () => {
    expect(
      renderTable(
        ["REF", "N", "NAME"],
        [
          ["a/b", "10", "Kurz"],
          ["lang/langer-name", "2", ""],
        ],
      ),
    ).toBe(
      ["REF               N   NAME", "a/b               10  Kurz", "lang/langer-name  2"].join(
        "\n",
      ),
    );
  });

  test("Zellen sind einzeilig und ohne Steuerzeichen", () => {
    // Zeilenumbruch, ESC und BEL werden zu Leerzeichen.
    expect(renderTable(["A", "B"], [["x\ny", "\u001b[31mrot\u0007"]])).toBe(
      "A    B\nx y   [31mrot",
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
])("formatSize(%i) ist %s", (bytes, expected) => {
  expect(formatSize(bytes)).toBe(expected);
});

test("plain und excerpt entfernen Steuerzeichen und kürzen mit …", () => {
  expect(plain("a\u001b[2Jb\nc\u0000d")).toBe("a [2Jb c d");
  expect(excerpt("  viel   Platz\n\nund Zeilen  ", 100)).toBe("viel Platz und Zeilen");
  expect(excerpt("abcdefghij", 5)).toBe("abcd…");
  expect(excerpt("abcde", 5)).toBe("abcde");
});

test("formatTime schneidet auf Minuten (UTC), shortHash auf zwölf Stellen", () => {
  expect(formatTime("2026-10-19T12:34:56.789Z")).toBe("2026-10-19 12:34");
  expect(shortHash("0123456789abcdef0123")).toBe("0123456789ab");
});

test("plain macht auch Richtungs-, Zero-Width- und Tag-Zeichen zu Leerzeichen", () => {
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
])("escapeControl(%j, keepLines %s) ist %j", (text, keepLines, expected) => {
  expect(escapeControl(text, keepLines)).toBe(expected);
});

test("escapeJsonText ersetzt nur die versteckenden Zeichen, auch außerhalb der Grundebene, und ändert den Wert nicht", () => {
  const value = { a: "x\u009by\u202ez\u{e0041}😀é" };
  const text = escapeJsonText(JSON.stringify(value, null, 2));
  expect(text).toContain("x\\u009by\\u202ez\\udb40\\udc41😀é");
  expect(JSON.parse(text)).toEqual(value);
});
