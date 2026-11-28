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

test("Ergebnis: Text für Menschen auf stdout, Hinweise und Fehler auf stderr", () => {
  const { out, stdout, stderr } = setup();
  out.result({ a: 1 }, "hallo");
  out.note("hinweis");
  out.error(new CliError("x", "kaputt"));
  expect(stdout()).toBe("hallo\n");
  expect(stderr()).toBe("hinweis\nkiste: kaputt\n");
});

test("--json: stdout ist ein JSON-Dokument, auch bei Fehlern; stderr bleibt leer", () => {
  const ok = setup({ json: true });
  ok.out.result({ a: 1 }, "hallo");
  ok.out.note("hinweis");
  expect(JSON.parse(ok.stdout())).toEqual({ a: 1 });
  expect(ok.stderr()).toBe("");

  const failed = setup({ json: true });
  failed.out.error(new CliError("network", "weg"));
  expect(JSON.parse(failed.stdout())).toEqual({ error: { code: "network", message: "weg" } });
  expect(failed.stderr()).toBe("");

  // Der Code des Servers steht zusätzlich da, wenn es einen gab; für Menschen nicht.
  const fromServer = new CliError("forbidden", "Nein", 1, "insufficient_scope");
  const machine = setup({ json: true });
  machine.out.error(fromServer);
  expect(JSON.parse(machine.stdout())).toEqual({
    error: { code: "forbidden", message: "Nein", serverCode: "insufficient_scope" },
  });
  const human = setup();
  human.out.error(fromServer);
  expect(human.stderr()).toBe("kiste: Nein\n");

  // Daten zum Fehler (`details`, z. B. das vorhandene Projekt bei `slug_taken`) nur mit --json.
  const withDetails = new CliError("slug_taken", "Gibt es schon", 1, "slug_taken", {
    project: { id: "p1", slug: "space-boys", name: "Space Boys" },
  });
  const detailed = setup({ json: true });
  detailed.out.error(withDetails);
  expect(JSON.parse(detailed.stdout())).toEqual({
    error: {
      code: "slug_taken",
      message: "Gibt es schon",
      serverCode: "slug_taken",
      details: { project: { id: "p1", slug: "space-boys", name: "Space Boys" } },
    },
  });
  const humanDetails = setup();
  humanDetails.out.error(withDetails);
  expect(humanDetails.stderr()).toBe("kiste: Gibt es schon\n");
  // `with` ändert Code und Meldung, die Daten bleiben.
  expect(withDetails.with("conflict", "Anders").details).toEqual(withDetails.details);
});

test("--quiet unterdrückt Ergebnis und Hinweise, aber keine Fehler und nicht --json", () => {
  const human = setup({ quiet: true });
  human.out.result({}, "hallo");
  human.out.note("hinweis");
  human.out.error(new CliError("x", "kaputt"));
  expect(human.stdout()).toBe("");
  expect(human.stderr()).toBe("kiste: kaputt\n");

  const machine = setup({ quiet: true, json: true });
  machine.out.result({ a: 1 }, "hallo");
  expect(JSON.parse(machine.stdout())).toEqual({ a: 1 });
});

test("alert: eine Zeile auf stderr in jeder Betriebsart, auch mit --quiet und --json", () => {
  for (const mode of [{}, { quiet: true }, { json: true }, { quiet: true, json: true }]) {
    const { out, stdout, stderr } = setup(mode);
    out.alert("Projekt \u001b[31mx übersprungen");
    expect(stdout()).toBe("");
    expect(stderr()).toBe("kiste: Projekt \\x1b[31mx übersprungen\n");
  }
});

test("ein vermerktes Geheimnis steht in keiner Ausgabe, auch maskiert in JSON", () => {
  const secret = 'ab"c\\d é';
  for (const json of [false, true]) {
    const { out, stdout, stderr } = setup({ json });
    out.addSecret(secret);
    out.result({ leak: secret, inText: `x ${secret} y` }, `Text ${secret}`);
    out.note(`Hinweis ${secret}`);
    out.error(new CliError("x", `Fehler ${secret}`));
    for (const text of [stdout(), stderr()]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(JSON.stringify(secret).slice(1, -1));
    }
    expect(stdout() + stderr()).toContain("[redacted]");
  }
});

test("enthält ein Geheimnis ein anderes, bleibt kein Rest stehen", () => {
  const { out, stdout } = setup();
  out.addSecret("abc");
  out.addSecret("abcdef");
  out.result({}, "x abcdef y");
  expect(stdout()).toBe("x [redacted] y\n");
});

// Texte aus Daten und Meldungen des Servers dürfen das Terminal nicht steuern (ESC-Folgen, 8-Bit-CSI, Richtungs- und
// Zero-Width-Zeichen, Zeilentrenner); sie erscheinen sichtbar maskiert. Die Zeichen stehen als Codepunkte da, damit kein
// Werkzeug sie im Quelltext in unsichtbare Zeichen verwandelt.
const chars = (...codes: number[]) => String.fromCodePoint(...codes);
const ESC = chars(0x1b);
const HOSTILE = [
  `a${ESC}[2J${ESC}]0;pwned${chars(0x07)}b`,
  `${chars(0x9b)}31mc${chars(0x202e)}def${chars(0x200b)}g${chars(0x2028)}h${chars(0x2066)}i${chars(0xe0041)}j`,
  `${chars(0x0d, 0x00)}`,
].join("");
const MASKED =
  "a\\x1b[2J\\x1b]0;pwned\\x07b\\x9b31mc\\u202edef\\u200bg\\u2028h\\u2066i\\u{e0041}j\\r\\x00";
/** Die Codepunkte, die ein Terminal steuern oder Text verbergen (unabhängig von der Liste in `format.ts` aufgeschrieben). */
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

test("Text für Menschen: Steuer- und Richtungszeichen erscheinen als \\x… und \\u…, Zeilenumbruch und Tabulator im Ergebnis bleiben", () => {
  const { out, stdout, stderr } = setup();
  out.result({}, `zeile 1\n\tzeile 2 ${HOSTILE}\nzeile 3`);
  out.note(`Hinweis ${HOSTILE}\nzweite Zeile`);
  out.error(new CliError("x", `Fehler ${HOSTILE}\nund noch eine`));
  expect(dangerous(stdout())).toBe(false);
  expect(dangerous(stderr())).toBe(false);
  expect(stdout()).toBe(`zeile 1\n\tzeile 2 ${MASKED}\nzeile 3\n`);
  // Eine Meldung ist eine Zeile: Auch der Zeilenumbruch darin ist maskiert (kein Einschleusen weiterer Zeilen).
  expect(stderr().split("\n")).toHaveLength(3);
  expect(stderr()).toContain(`Hinweis ${MASKED}\\nzweite Zeile\n`);
  expect(stderr()).toContain(`kiste: Fehler ${MASKED}\\nund noch eine\n`);
});

test("--json: derselbe JSON-Wert, aber ohne rohe Steuer- und Richtungszeichen im Text", () => {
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

test("Geheimnisse werden vor dem Maskieren entfernt: kein Rest, auch wenn Steuerzeichen daneben stehen", () => {
  const { out, stderr } = setup();
  out.addSecret("kiste_geheim-0123456789");
  out.error(new CliError("x", `${ESC}[31mBearer kiste_geheim-0123456789${ESC}[0m`));
  expect(stderr()).toBe("kiste: \\x1b[31mBearer [redacted]\\x1b[0m\n");
});
