import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  choiceOption,
  integerOption,
  jsonObjectOption,
  parseJson,
  stringOption,
  stringsOption,
  tagsOption,
  textOption,
  timeOption,
} from "./options.ts";
import { tempDir } from "./testing.ts";

describe("Optionen lesen", () => {
  test("stringOption und stringsOption", () => {
    expect(stringOption({ a: "x" }, "a")).toBe("x");
    expect(stringOption({ a: true }, "a")).toBeUndefined();
    expect(stringOption({}, "a")).toBeUndefined();
    expect(stringsOption({ a: ["x", "y"] }, "a")).toEqual(["x", "y"]);
    expect(stringsOption({}, "a")).toEqual([]);
  });

  test("integerOption: ganze Zahlen im Bereich, sonst ein Aufruffehler (Exit 2)", () => {
    expect(integerOption({}, "n", { min: 1 })).toBeUndefined();
    expect(integerOption({ n: "5" }, "n", { min: 1, max: 10 })).toBe(5);
    for (const bad of ["0", "11", "-1", "1.5", "1e2", " 3", "", "drei"]) {
      expect(() => integerOption({ n: bad }, "n", { min: 1, max: 10 })).toThrow(
        expect.objectContaining({ code: "usage", exitCode: 2 }),
      );
    }
    expect(() => integerOption({ n: "0" }, "n", { min: 1 })).toThrow("from 1 or more");
  });

  test("choiceOption nennt die Möglichkeiten", () => {
    expect(choiceOption({ t: "a" }, "t", ["a", "b"] as const)).toBe("a");
    expect(choiceOption({}, "t", ["a", "b"] as const)).toBeUndefined();
    expect(() => choiceOption({ t: "c" }, "t", ["a", "b"] as const)).toThrow(
      '--t must be one of a, b, not "c".',
    );
  });
});

describe("timeOption", () => {
  test("Zeitpunkte mit Zeitzone und Daten werden zu UTC in ISO-Schreibweise, wie der Server sie annimmt", () => {
    const time = (raw: string) => timeOption({ since: raw }, "since");
    expect(timeOption({}, "since")).toBeUndefined();
    expect(time("2026-10-19T08:00:00.123Z")).toBe("2026-10-19T08:00:00.123Z");
    expect(time("2026-10-19T08:00Z")).toBe("2026-10-19T08:00:00.000Z");
    expect(time("2026-10-19T10:00:00+02:00")).toBe("2026-10-19T08:00:00.000Z");
    expect(time("2026-10-19")).toBe("2026-10-19T00:00:00.000Z");
    expect(time("2024-02-29")).toBe("2024-02-29T00:00:00.000Z");
  });

  test.each([
    "gestern",
    "2h",
    "",
    // ohne Zeitzone (je nach Rechner ein anderer Zeitpunkt)
    "2026-10-19T08:00:00",
    // Daten und Zeiten, die es nicht gibt
    "2026-02-30",
    "2026-13-01",
    "2025-02-29",
    "2026-10-19T24:00:00Z",
    "2026-10-19T08:60:00Z",
    "2026-10-19 08:00:00Z",
  ])('"%s" ist ein Aufruffehler (Exit 2)', (raw) => {
    expect(() => timeOption({ since: raw }, "since")).toThrow(
      expect.objectContaining({ code: "usage", exitCode: 2 }),
    );
  });
});

describe("parseJson", () => {
  test("liest JSON wie JSON.parse, aber ohne ganze Zahlen über 2^53 stillschweigend zu runden", () => {
    expect(parseJson('{"a": [1, 2.5, -3, 1e30, "x"], "b": null}')).toEqual({
      ok: true,
      value: { a: [1, 2.5, -3, 1e30, "x"], b: null },
    });
    // Genau die größte sichere Zahl ist in Ordnung, die nächste nicht.
    expect(parseJson("9007199254740991")).toEqual({ ok: true, value: 9007199254740991 });
    expect(parseJson("9007199254740992")).toEqual({
      ok: false,
      problem: "unsafe-integer",
      digits: "9007199254740992",
    });
    expect(parseJson('{"seed": 18446744073709551615}')).toEqual({
      ok: false,
      problem: "unsafe-integer",
      digits: "18446744073709551615",
    });
    expect(parseJson('[1, {"x": -9007199254740993}]')).toMatchObject({
      problem: "unsafe-integer",
      digits: "-9007199254740993",
    });
    // Als Zeichenkette (der richtige Weg) und als Gleitkommazahl bleibt es, wie es ist.
    expect(parseJson('{"seed": "18446744073709551615"}')).toEqual({
      ok: true,
      value: { seed: "18446744073709551615" },
    });
    expect(parseJson("12345678901234567890.5")).toMatchObject({ ok: true });
    expect(parseJson("1e400")).toMatchObject({ ok: true });
  });

  test("kaputtes JSON ist ein Syntaxfehler ohne die Meldung von JSON.parse", () => {
    for (const text of ["{nope", "", "[1,]", '{"a": }']) {
      expect(parseJson(text)).toEqual({ ok: false, problem: "syntax" });
    }
  });
});

describe("jsonObjectOption", () => {
  test("JSON im Wert oder in einer Datei", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "m.json"), '{"seed": 7, "nested": {"a": [1]}}');
    expect(await jsonObjectOption({ m: '{"a": 1}' }, "m")).toEqual({ a: 1 });
    expect(await jsonObjectOption({ m: `@${join(dir, "m.json")}` }, "m")).toEqual({
      seed: 7,
      nested: { a: [1] },
    });
    expect(await jsonObjectOption({}, "m")).toBeUndefined();
  });

  test("eine ganze Zahl über 2^53 ist ein Aufruffehler, der sagt, wie man sie schreibt; lange Zahlen werden gekürzt", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "seed.json"), '{"seed": 18446744073709551615}');
    for (const raw of ['{"seed": 18446744073709551615}', `@${join(dir, "seed.json")}`]) {
      await expect(jsonObjectOption({ m: raw }, "m")).rejects.toMatchObject({
        code: "usage",
        exitCode: 2,
        message: expect.stringContaining(
          'Write such numbers, e.g. a seed, as strings: "seed": "18446744073709551615".',
        ),
      });
    }
    const long = "1".repeat(60);
    const failure = await jsonObjectOption({ m: `{"n": ${long}}` }, "m").catch((e: Error) => e);
    expect((failure as Error).message).not.toContain(long);
    expect((failure as Error).message).toContain(`${"1".repeat(40)}…`);
  });

  test.each(["[1]", "3", '"x"', "null", "true"])("%s ist kein Objekt", async (raw) => {
    await expect(jsonObjectOption({ m: raw }, "m")).rejects.toThrow("must be a JSON object");
  });

  test("kaputtes JSON und unlesbare Datei: Aufruffehler ohne die Meldung von JSON.parse oder des Dateisystems", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "kaputt.json"), '{"token": "geheim"');
    const failures = await Promise.all(
      ['{"token": "geheim"', `@${join(dir, "kaputt.json")}`, `@${join(dir, "fehlt.json")}`].map(
        (raw) => jsonObjectOption({ m: raw }, "m").catch((e: Error) => e),
      ),
    );
    for (const failure of failures) {
      expect(failure).toMatchObject({ code: "usage", exitCode: 2 });
      expect((failure as Error).message).not.toMatch(/geheim|Unexpected|ENOENT|position/);
    }
  });
});

describe("textOption", () => {
  test("Text im Wert oder in einer Datei, aus der Datei ohne Leerraum am Ende", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "t.txt"), "Ruhig und weit\n\n");
    expect(await textOption({}, "d")).toBeUndefined();
    expect(await textOption({ d: "direkt" }, "d")).toBe("direkt");
    expect(await textOption({ d: "" }, "d")).toBe("");
    expect(await textOption({ d: `@${join(dir, "t.txt")}` }, "d")).toBe("Ruhig und weit");
  });

  test("unlesbare Datei: Aufruffehler ohne die Meldung des Dateisystems", async () => {
    await expect(textOption({ d: "@/gibt/es/nicht.txt" }, "d")).rejects.toThrow(
      expect.objectContaining({
        code: "usage",
        exitCode: 2,
        message: '--d: cannot read the file "/gibt/es/nicht.txt".',
      }),
    );
  });
});

describe("tagsOption", () => {
  test("normalisiert wie der Server, ohne Doppelte, in der Reihenfolge der Angabe", () => {
    expect(tagsOption({}, "tag")).toEqual([]);
    expect(
      tagsOption({ tag: ["Stil/Rost", " schiff ", "stil/rost", "Mein Tag", "a//b"] }, "tag"),
    ).toEqual(["stil/rost", "schiff", "mein-tag", "a/b"]);
  });

  test.each(["", "/", "kaputt?", "x".repeat(101)])(
    "%j ist ein Aufruffehler (Exit 2), der die Regeln nennt",
    (bad) => {
      expect(() => tagsOption({ untag: ["gut", bad] }, "untag")).toThrow(
        expect.objectContaining({
          code: "usage",
          exitCode: 2,
          message: expect.stringMatching(
            /^--untag: ".*" is not a valid tag\. Use letters, digits, "_" and "-", parts separated by "\/" \(e\.g\. stil\/rost\), at most 100 characters\.$/,
          ),
        }),
      );
    },
  );

  test("ein langer Tag steht gekürzt in der Meldung", () => {
    expect(() => tagsOption({ tag: ["?".repeat(300)] }, "tag")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("?".repeat(100)) }),
    );
  });
});
