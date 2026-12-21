import { expect, test } from "vitest";
import { CliError } from "./errors.ts";
import { createOutput } from "./output.ts";

function setup(mode: { json?: boolean; quiet?: boolean } = {}) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = createOutput({
    stdout: { write: (s) => stdout.push(s) },
    stderr: { write: (s) => stderr.push(s) },
    json: mode.json ?? false,
    quiet: mode.quiet ?? false,
  });
  return { out, stdout: () => stdout.join(""), stderr: () => stderr.join("") };
}

test("result: text for humans on stdout, hints and errors on stderr", () => {
  const { out, stdout, stderr } = setup();
  out.result({ a: 1 }, "hello");
  out.note("hint");
  out.error(new CliError("x", "broken"));
  expect(stdout()).toBe("hello\n");
  expect(stderr()).toBe("hint\nkiste: broken\n");
});

test("--json: stdout is one JSON document, errors included; stderr stays empty", () => {
  const ok = setup({ json: true });
  ok.out.result({ a: 1 }, "hello");
  ok.out.note("hint");
  expect(JSON.parse(ok.stdout())).toEqual({ a: 1 });
  expect(ok.stderr()).toBe("");

  const failed = setup({ json: true });
  failed.out.error(new CliError("network", "gone"));
  expect(JSON.parse(failed.stdout())).toEqual({ error: { code: "network", message: "gone" } });
  expect(failed.stderr()).toBe("");

  // The server's code is shown as well if there was one; not for humans.
  const fromServer = new CliError("forbidden", "No", 1, "insufficient_scope");
  const machine = setup({ json: true });
  machine.out.error(fromServer);
  expect(JSON.parse(machine.stdout())).toEqual({
    error: { code: "forbidden", message: "No", serverCode: "insufficient_scope" },
  });
  const human = setup();
  human.out.error(fromServer);
  expect(human.stderr()).toBe("kiste: No\n");

  // Data about the error (`details`, e.g. the existing project for `slug_taken`) only with --json.
  const withDetails = new CliError("slug_taken", "Already exists", 1, "slug_taken", {
    project: { id: "p1", slug: "moonbase", name: "Moonbase" },
  });
  const detailed = setup({ json: true });
  detailed.out.error(withDetails);
  expect(JSON.parse(detailed.stdout())).toEqual({
    error: {
      code: "slug_taken",
      message: "Already exists",
      serverCode: "slug_taken",
      details: { project: { id: "p1", slug: "moonbase", name: "Moonbase" } },
    },
  });
  const humanDetails = setup();
  humanDetails.out.error(withDetails);
  expect(humanDetails.stderr()).toBe("kiste: Already exists\n");
  // `with` changes code and message; the details stay.
  expect(withDetails.with("conflict", "Different").details).toEqual(withDetails.details);
});

test("--quiet suppresses result and hints, but not errors and not --json", () => {
  const human = setup({ quiet: true });
  human.out.result({}, "hello");
  human.out.note("hint");
  human.out.error(new CliError("x", "broken"));
  expect(human.stdout()).toBe("");
  expect(human.stderr()).toBe("kiste: broken\n");

  const machine = setup({ quiet: true, json: true });
  machine.out.result({ a: 1 }, "hello");
  expect(JSON.parse(machine.stdout())).toEqual({ a: 1 });
});

test("alert: one line on stderr in every mode, including --quiet and --json", () => {
  for (const mode of [{}, { quiet: true }, { json: true }, { quiet: true, json: true }]) {
    const { out, stdout, stderr } = setup(mode);
    out.alert("Project \u001b[31mx skipped");
    expect(stdout()).toBe("");
    expect(stderr()).toBe("kiste: Project \\x1b[31mx skipped\n");
  }
});

test("a registered secret appears in no output, not even escaped in JSON", () => {
  const secret = 'ab"c\\d é';
  for (const json of [false, true]) {
    const { out, stdout, stderr } = setup({ json });
    out.addSecret(secret);
    out.result({ leak: secret, inText: `x ${secret} y` }, `Text ${secret}`);
    out.note(`Hint ${secret}`);
    out.error(new CliError("x", `Error ${secret}`));
    for (const text of [stdout(), stderr()]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
    }
    expect(stdout() + stderr()).toContain("[redacted]");
  }
});

test("if a secret contains another one, no remainder is left", () => {
  const { out, stdout } = setup();
  out.addSecret("abc");
  out.addSecret("abcdef");
  out.result({}, "x abcdef y");
  expect(stdout()).toBe("x [redacted] y\n");
});

test("a short secret is only redacted where it stands alone, so the rest of the output stays readable (#54)", () => {
  const { out, stdout } = setup();
  out.addSecret("ab");
  out.result({}, "token ab, about the tab: Bearer ab\nab");
  expect(stdout()).toBe("token [redacted], about the tab: Bearer [redacted]\n[redacted]\n");
});

test("a secret of normal length is redacted anywhere, also inside a longer word", () => {
  const secret = "kst_0123456789abcdefXYZ";
  const { out, stdout } = setup();
  out.addSecret(secret);
  out.result({}, `x${secret}y`);
  expect(stdout()).toBe("x[redacted]y\n");
});

// Text from data and server messages must not control the terminal (ESC sequences, 8-bit CSI, direction and zero-width
// characters, line separators); they appear visibly escaped. The characters are written as code points, so that no tool
// turns them into invisible characters in the source.
const chars = (...codes: number[]) => String.fromCodePoint(...codes);
const ESC = chars(0x1b);
const HOSTILE = [
  `a${ESC}[2J${ESC}]0;pwned${chars(0x07)}b`,
  `${chars(0x9b)}31mc${chars(0x202e)}def${chars(0x200b)}g${chars(0x2028)}h${chars(0x2066)}i${chars(0xe0041)}j`,
  `${chars(0x0d, 0x00)}`,
].join("");
const MASKED =
  "a\\x1b[2J\\x1b]0;pwned\\x07b\\x9b31mc\\u202edef\\u200bg\\u2028h\\u2066i\\u{e0041}j\\r\\x00";
/** The code points that control a terminal or hide text (written down independently of the list in `format.ts`). */
const DANGEROUS_RANGES = [
  [0x00, 0x08],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0x061c, 0x061c],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
] as const;
const dangerous = (text: string) =>
  [...text].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return DANGEROUS_RANGES.some(([from, to]) => code >= from && code <= to);
  });

test("text for humans: control and direction characters appear as \\x… and \\u…, line breaks and tabs in the result stay", () => {
  const { out, stdout, stderr } = setup();
  out.result({}, `line 1\n\tline 2 ${HOSTILE}\nline 3`);
  out.note(`Hint ${HOSTILE}\nsecond line`);
  out.error(new CliError("x", `Error ${HOSTILE}\nand one more`));
  expect(dangerous(stdout())).toBe(false);
  expect(dangerous(stderr())).toBe(false);
  expect(stdout()).toBe(`line 1\n\tline 2 ${MASKED}\nline 3\n`);
  // A message is one line: the line break in it is escaped too (no injecting further lines).
  expect(stderr().split("\n")).toHaveLength(3);
  expect(stderr()).toContain(`Hint ${MASKED}\\nsecond line\n`);
  expect(stderr()).toContain(`kiste: Error ${MASKED}\\nand one more\n`);
});

test("--json: the same JSON value, but without raw control and direction characters in the text", () => {
  const ok = setup({ json: true });
  ok.out.result({ name: HOSTILE, nested: [HOSTILE] }, "egal");
  expect(dangerous(ok.stdout())).toBe(false);
  expect(JSON.parse(ok.stdout())).toEqual({ name: HOSTILE, nested: [HOSTILE] });

  const failed = setup({ json: true });
  failed.out.error(new CliError("server", HOSTILE));
  expect(dangerous(failed.stdout())).toBe(false);
  expect(JSON.parse(failed.stdout()).error.message).toBe(HOSTILE);
  expect(failed.stderr()).toBe("");
});

test("secrets are removed before escaping: no remainder, even with control characters next to them", () => {
  const { out, stderr } = setup();
  out.addSecret("kiste_secret-0123456789");
  out.error(new CliError("x", `${ESC}[31mBearer kiste_secret-0123456789${ESC}[0m`));
  expect(stderr()).toBe("kiste: \\x1b[31mBearer [redacted]\\x1b[0m\n");
});
