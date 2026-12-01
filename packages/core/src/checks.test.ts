import { describe, expect, test } from "vitest";
import {
  CHECKS_MAX,
  checksOf,
  checksSummary,
  compareChecks,
  isCheck,
  isCheckList,
} from "./checks.ts";
import { CheckSchema, ChecksSchema, checkChecks, parseChecks } from "./checks-schema.ts";
import { DomainError } from "./index.ts";

const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `c${i}`, pass: true }));

describe("ChecksSchema", () => {
  test.each([
    [[]],
    [[{ name: "triangles", pass: true }]],
    [
      [
        { name: "triangles", pass: true, value: 1840, detail: "≤ 2000", rendition: "preview-glb" },
        { name: "scale", pass: false, value: "0.8 m" },
      ],
    ],
    [many(CHECKS_MAX)],
    [[{ name: "x".repeat(200), pass: false, detail: "d".repeat(2000), value: "" }]],
  ])("valid: %j", (checks) => {
    expect(parseChecks(checks)).toEqual(checks);
  });

  test.each([
    [[{ pass: true }], "[0] name must be a text of 1 to 200 characters"],
    [[{ name: "", pass: true }], "[0] name must"],
    [[{ name: "x".repeat(201), pass: true }], "[0] name must"],
    [[{ name: "a", pass: "yes" }], "[0] pass must be true or false"],
    [[{ name: "a", pass: true, value: { n: 1 } }], "value must be a number or a text"],
    [[{ name: "a", pass: true, value: "v".repeat(201) }], "value must"],
    [[{ name: "a", pass: true, detail: "d".repeat(2001) }], "detail must"],
    [[{ name: "a", pass: true, rendition: "Preview GLB" }], "rendition must"],
    [[{ name: "a", pass: true, ok: 1 }], "[0] does not know ok"],
    [
      [
        { name: "a", pass: true },
        { name: "a", pass: false },
      ],
      '[1] name "a" occurs more than once',
    ],
    [many(CHECKS_MAX + 1), "at most 100 checks"],
    [{ name: "a", pass: true }, "must be a list"],
    [null, "Invalid metadata.checks"],
  ])("invalid: %j", (checks, message) => {
    let error: unknown;
    try {
      parseChecks(checks);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("invalid");
    expect((error as DomainError).message).toMatch(/^Invalid metadata\.checks: /);
    expect((error as DomainError).message).toContain(message);
  });
});

test("isCheck and isCheckList (without Zod, for the browser) judge like the schemas", () => {
  const checks: unknown[] = [
    { name: "a", pass: true },
    { name: "a", pass: false, value: 0, detail: "", rendition: "thumb-256" },
    { name: "a", pass: true, value: -1.5 },
    { name: "a", pass: true, value: Number.NaN },
    { name: "a", pass: true, value: Number.POSITIVE_INFINITY },
    { name: "a", pass: true, value: "v".repeat(200) },
    { name: "a", pass: true, value: "v".repeat(201) },
    { name: "a", pass: true, value: true },
    { name: "a", pass: true, value: null },
    { name: "a", pass: true, detail: 3 },
    { name: "a", pass: true, rendition: "-glb" },
    { name: "a", pass: true, rendition: "" },
    { name: "a", pass: 1 },
    { name: "", pass: true },
    { name: 1, pass: true },
    { name: "a", pass: true, extra: 1 },
    { name: "a", pass: true, value: undefined },
    ["a", true],
    null,
    "a",
  ];
  for (const value of checks) {
    expect(isCheck(value), JSON.stringify(value)).toBe(CheckSchema.safeParse(value).success);
  }
  const lists: unknown[] = [
    [],
    many(CHECKS_MAX),
    many(CHECKS_MAX + 1),
    [
      { name: "a", pass: true },
      { name: "a", pass: true },
    ],
    [{ name: "a", pass: true }, null],
    {},
    null,
  ];
  for (const value of lists) {
    expect(isCheckList(value), JSON.stringify(value)?.slice(0, 80)).toBe(
      ChecksSchema.safeParse(value).success,
    );
  }
});

test("checkChecks only checks when checks is present", () => {
  expect(() => checkChecks(undefined)).not.toThrow();
  expect(() => checkChecks({ farbe: "rot" })).not.toThrow();
  expect(() => checkChecks({ checks: [{ name: "a", pass: true }] })).not.toThrow();
  expect(() => checkChecks({ checks: "alles gut" })).toThrow(DomainError);
});

test("checksOf: only valid, non-empty lists", () => {
  const list = [{ name: "a", pass: true }];
  expect(checksOf({ checks: list })).toEqual(list);
  expect(checksOf({ checks: [] })).toBeUndefined();
  expect(checksOf({ checks: [{ name: "a" }] })).toBeUndefined();
  expect(checksOf({})).toBeUndefined();
  expect(checksOf(null)).toBeUndefined();
});

test("checksSummary counts passed ones", () => {
  expect(
    checksSummary([
      { name: "a", pass: true },
      { name: "b", pass: false },
      { name: "c", pass: true },
    ]),
  ).toEqual({ passed: 2, total: 3 });
});

test("compareChecks: newly passed, newly failed, new, dropped, same", () => {
  const before = [
    { name: "fixed", pass: false },
    { name: "broken", pass: true },
    { name: "gone", pass: true },
    { name: "same", pass: true },
  ];
  const now = [
    { name: "same", pass: true },
    { name: "broken", pass: false },
    { name: "fixed", pass: true },
    { name: "new", pass: false },
  ];
  expect(compareChecks(now, before).map(({ name, change }) => [name, change])).toEqual([
    ["same", "same"],
    ["broken", "broken"],
    ["fixed", "fixed"],
    ["new", "added"],
    ["gone", "removed"],
  ]);
  const [, broken, , added, removed] = compareChecks(now, before);
  expect(broken).toMatchObject({ check: { pass: false }, before: { pass: true } });
  expect(added?.before).toBeUndefined();
  expect(removed?.check).toBeUndefined();
});
