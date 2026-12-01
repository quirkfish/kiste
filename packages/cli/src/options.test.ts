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

describe("reading options", () => {
  test("stringOption and stringsOption", () => {
    expect(stringOption({ a: "x" }, "a")).toBe("x");
    expect(stringOption({ a: true }, "a")).toBeUndefined();
    expect(stringOption({}, "a")).toBeUndefined();
    expect(stringsOption({ a: ["x", "y"] }, "a")).toEqual(["x", "y"]);
    expect(stringsOption({}, "a")).toEqual([]);
  });

  test("integerOption: integers in range, otherwise a usage error (exit 2)", () => {
    expect(integerOption({}, "n", { min: 1 })).toBeUndefined();
    expect(integerOption({ n: "5" }, "n", { min: 1, max: 10 })).toBe(5);
    for (const bad of ["0", "11", "-1", "1.5", "1e2", " 3", "", "three"]) {
      expect(() => integerOption({ n: bad }, "n", { min: 1, max: 10 })).toThrow(
        expect.objectContaining({ code: "usage", exitCode: 2 }),
      );
    }
    expect(() => integerOption({ n: "0" }, "n", { min: 1 })).toThrow("from 1 or more");
  });

  test("choiceOption names the choices", () => {
    expect(choiceOption({ t: "a" }, "t", ["a", "b"] as const)).toBe("a");
    expect(choiceOption({}, "t", ["a", "b"] as const)).toBeUndefined();
    expect(() => choiceOption({ t: "c" }, "t", ["a", "b"] as const)).toThrow(
      '--t must be one of a, b, not "c".',
    );
  });
});

describe("timeOption", () => {
  test("points in time with a time zone and dates become UTC in ISO notation, as the server accepts them", () => {
    const time = (raw: string) => timeOption({ since: raw }, "since");
    expect(timeOption({}, "since")).toBeUndefined();
    expect(time("2026-10-19T08:00:00.123Z")).toBe("2026-10-19T08:00:00.123Z");
    expect(time("2026-10-19T08:00Z")).toBe("2026-10-19T08:00:00.000Z");
    expect(time("2026-10-19T10:00:00+02:00")).toBe("2026-10-19T08:00:00.000Z");
    expect(time("2026-10-19")).toBe("2026-10-19T00:00:00.000Z");
    expect(time("2024-02-29")).toBe("2024-02-29T00:00:00.000Z");
  });

  test.each([
    "yesterday",
    "2h",
    "",
    // without a time zone (a different point in time depending on the machine)
    "2026-10-19T08:00:00",
    // dates and times that do not exist
    "2026-02-30",
    "2026-13-01",
    "2025-02-29",
    "2026-10-19T24:00:00Z",
    "2026-10-19T08:60:00Z",
    "2026-10-19 08:00:00Z",
  ])('"%s" is a usage error (exit 2)', (raw) => {
    expect(() => timeOption({ since: raw }, "since")).toThrow(
      expect.objectContaining({ code: "usage", exitCode: 2 }),
    );
  });
});

describe("parseJson", () => {
  test("reads JSON like JSON.parse, but without silently rounding integers above 2^53", () => {
    expect(parseJson('{"a": [1, 2.5, -3, 1e30, "x"], "b": null}')).toEqual({
      ok: true,
      value: { a: [1, 2.5, -3, 1e30, "x"], b: null },
    });
    // Exactly the largest safe integer is fine, the next one is not.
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
    // As a string (the right way) and as a floating-point number it stays as it is.
    expect(parseJson('{"seed": "18446744073709551615"}')).toEqual({
      ok: true,
      value: { seed: "18446744073709551615" },
    });
    expect(parseJson("12345678901234567890.5")).toMatchObject({ ok: true });
    expect(parseJson("1e400")).toMatchObject({ ok: true });
  });

  test("broken JSON is a syntax error without the message of JSON.parse", () => {
    for (const text of ["{nope", "", "[1,]", '{"a": }']) {
      expect(parseJson(text)).toEqual({ ok: false, problem: "syntax" });
    }
  });
});

describe("jsonObjectOption", () => {
  test("JSON in the value or in a file", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "m.json"), '{"seed": 7, "nested": {"a": [1]}}');
    expect(await jsonObjectOption({ m: '{"a": 1}' }, "m")).toEqual({ a: 1 });
    expect(await jsonObjectOption({ m: `@${join(dir, "m.json")}` }, "m")).toEqual({
      seed: 7,
      nested: { a: [1] },
    });
    expect(await jsonObjectOption({}, "m")).toBeUndefined();
  });

  test("an integer above 2^53 is a usage error that says how to write it; long numbers are shortened", async () => {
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

  test.each(["[1]", "3", '"x"', "null", "true"])("%s is not an object", async (raw) => {
    await expect(jsonObjectOption({ m: raw }, "m")).rejects.toThrow("must be a JSON object");
  });

  test("broken JSON and unreadable file: usage error without the message of JSON.parse or the file system", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "broken.json"), '{"token": "secret"');
    const failures = await Promise.all(
      ['{"token": "secret"', `@${join(dir, "broken.json")}`, `@${join(dir, "missing.json")}`].map(
        (raw) => jsonObjectOption({ m: raw }, "m").catch((e: Error) => e),
      ),
    );
    for (const failure of failures) {
      expect(failure).toMatchObject({ code: "usage", exitCode: 2 });
      expect((failure as Error).message).not.toMatch(/secret|Unexpected|ENOENT|position/);
    }
  });
});

describe("textOption", () => {
  test("text in the value or in a file, from the file without trailing whitespace", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "t.txt"), "Calm and wide\n\n");
    expect(await textOption({}, "d")).toBeUndefined();
    expect(await textOption({ d: "direct" }, "d")).toBe("direct");
    expect(await textOption({ d: "" }, "d")).toBe("");
    expect(await textOption({ d: `@${join(dir, "t.txt")}` }, "d")).toBe("Calm and wide");
  });

  test("unreadable file: usage error without the file system's message", async () => {
    await expect(textOption({ d: "@/does/not/exist.txt" }, "d")).rejects.toThrow(
      expect.objectContaining({
        code: "usage",
        exitCode: 2,
        message: '--d: cannot read the file "/does/not/exist.txt".',
      }),
    );
  });
});

describe("tagsOption", () => {
  test("normalised like the server, without duplicates, in the order given", () => {
    expect(tagsOption({}, "tag")).toEqual([]);
    expect(
      tagsOption({ tag: ["Style/Rust", " ship ", "style/rust", "My Tag", "a//b"] }, "tag"),
    ).toEqual(["style/rust", "ship", "my-tag", "a/b"]);
  });

  test.each(["", "/", "broken?", "x".repeat(101)])(
    "%j is a usage error (exit 2) that names the rules",
    (bad) => {
      expect(() => tagsOption({ untag: ["good", bad] }, "untag")).toThrow(
        expect.objectContaining({
          code: "usage",
          exitCode: 2,
          message: expect.stringMatching(
            /^--untag: ".*" is not a valid tag\. Use letters, digits, "_" and "-", parts separated by "\/" \(e\.g\. style\/rust\), at most 100 characters\.$/,
          ),
        }),
      );
    },
  );

  test("a long tag is shortened in the message", () => {
    expect(() => tagsOption({ tag: ["?".repeat(300)] }, "tag")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("?".repeat(100)) }),
    );
  });
});
