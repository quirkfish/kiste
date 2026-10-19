import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  choiceOption,
  integerOption,
  jsonObjectOption,
  stringOption,
  stringsOption,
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
