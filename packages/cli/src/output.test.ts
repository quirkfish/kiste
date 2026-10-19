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
