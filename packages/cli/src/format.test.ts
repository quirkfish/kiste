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

  test("eine Notiz steht eingerückt unter ihrer Zeile, eine leere oder fehlende nicht; sie macht keine Spalte breiter", () => {
    const rows = [
      ["a", "Eins"],
      ["b", "Zwei"],
      ["c", "Drei"],
    ];
    expect(renderTable(["R", "NAME"], rows, ["ein sehr langer Text\nüber zwei Zeilen", ""])).toBe(
      ["R  NAME", "a  Eins", "  ein sehr langer Text über zwei Zeilen", "b  Zwei", "c  Drei"].join(
        "\n",
      ),
    );
    expect(renderTable(["R", "NAME"], rows)).toBe(
      ["R  NAME", "a  Eins", "b  Zwei", "c  Drei"].join("\n"),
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

describe("formatAnchor und describeAnchor: wohin ein Kommentar zeigt", () => {
  const point: Anchor = { kind: "point", x: 0.61, y: 0.56 };

  test("Punkt im Bild: normiert, mit Pixeln nur wenn der Server sie kennt", () => {
    expect(formatAnchor(point)).toBe("x 0.61 · y 0.56");
    expect(describeAnchor(point, { x: 624, y: 573 })).toBe("x 0.61 · y 0.56 (px 624/573)");
    expect(describeAnchor(point, null)).toBe("x 0.61 · y 0.56");
    // Bei Video kommt die Zeit dazu.
    expect(formatAnchor({ kind: "point", x: 0.5, y: 0.25, t: 12.5 })).toBe(
      "x 0.5 · y 0.25 · t 0:12.5",
    );
  });

  test("Zahlen: höchstens drei Nachkommastellen, ohne überflüssige Nullen, mit Punkt (wie die Eingabe von --at)", () => {
    expect(formatAnchor({ kind: "point", x: 0.609375, y: 1 })).toBe("x 0.609 · y 1");
    expect(formatAnchor({ kind: "point", x: 0, y: 0.5 })).toBe("x 0 · y 0.5");
    expect(formatAnchor({ kind: "point", x: 0.0004, y: 0.9996 })).toBe("x 0 · y 1");
  });

  test("Rechteck: Maße normiert, die Pixel mit Position und Größe", () => {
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
  ])("Zeit %j ist %s (m:ss, wie die Eingabe von --at-time sie liest)", (range, expected) => {
    expect(formatAnchor({ kind: "time", ...range })).toBe(expected);
  });

  test("Zeilen: ein Bereich, eine Zeile; das Zitat nur in describeAnchor, einzeilig und gekürzt", () => {
    expect(formatAnchor({ kind: "lines", from: 12, to: 14 })).toBe("lines 12-14");
    expect(formatAnchor({ kind: "lines", from: 12 })).toBe("line 12");
    expect(formatAnchor({ kind: "lines", from: 12, to: 12 })).toBe("line 12");
    const quoted: Anchor = { kind: "lines", from: 12, to: 14, quote: "const x = 1;\n  return x;" };
    expect(formatAnchor(quoted)).toBe("lines 12-14");
    expect(describeAnchor(quoted, null)).toBe("lines 12-14: “const x = 1; return x;”");
    const long = { ...quoted, quote: `${"a".repeat(100)}` } satisfies Anchor;
    expect(describeAnchor(long, null)).toBe(`lines 12-14: “${"a".repeat(79)}…”`);
  });

  test("3D: Knoten und Position in Metern, mit ASCII-Minus; ohne Knoten nur die Position", () => {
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

  test("on: die Rendition, auf die sich der Anker bezieht", () => {
    expect(formatAnchor({ ...point, on: "thumb-1024" })).toBe("x 0.61 · y 0.56 (on thumb-1024)");
  });

  test("freie Texte (Zitat, Knoten, Rendition) sind einzeilig und ohne Steuerzeichen", () => {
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
