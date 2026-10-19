import { PassThrough, Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { type Input, readSecret } from "./prompt.ts";

const writer = () => {
  const chunks: string[] = [];
  return { write: (s: string) => chunks.push(s), text: () => chunks.join("") };
};

/** Ein Terminal: stdin mit `isTTY` und Rohmodus-Schalter, der aufgezeichnet wird. */
function terminal() {
  const input = new PassThrough() as PassThrough & Input & { raw: boolean[] };
  input.isTTY = true;
  input.raw = [];
  input.setRawMode = (mode) => input.raw.push(mode);
  return input;
}

describe("ohne Terminal (Pipe)", () => {
  test("liest die erste Zeile, ohne Aufforderung", async () => {
    const prompt = writer();
    const secret = await readSecret(Readable.from(["kiste_abc\nrest\n"]), prompt, "Token: ");
    expect(secret).toBe("kiste_abc");
    expect(prompt.text()).toBe("");
  });

  test("ohne Zeilenende, mit CRLF und über mehrere Abschnitte", async () => {
    expect(await readSecret(Readable.from(["kiste_abc"]), writer(), "")).toBe("kiste_abc");
    expect(await readSecret(Readable.from(["  kiste_abc\r\n"]), writer(), "")).toBe("kiste_abc");
    expect(await readSecret(Readable.from(["kis", "te_", "abc\n"]), writer(), "")).toBe(
      "kiste_abc",
    );
  });

  test("leere Eingabe ist ein Aufruffehler", async () => {
    await expect(readSecret(Readable.from([]), writer(), "")).rejects.toMatchObject({
      code: "usage",
    });
    await expect(readSecret(Readable.from(["  \n"]), writer(), "")).rejects.toMatchObject({
      code: "usage",
    });
  });
});

describe("am Terminal", () => {
  test("Rohmodus, Aufforderung auf dem Prompt-Kanal, Eingabe ohne Echo", async () => {
    const input = terminal();
    const prompt = writer();
    const result = readSecret(input, prompt, "Token: ");
    input.write("kiste_ab");
    input.write("c\r");
    expect(await result).toBe("kiste_abc");
    expect(input.raw).toEqual([true, false]);
    // Das Token steht nie in dem, was auf den Bildschirm geschrieben wird: nur Aufforderung und Zeilenumbruch.
    expect(prompt.text()).toBe("Token: \n");
  });

  test("Rücktaste, Pfeiltasten und Einfügen in Klammern", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("kisX\u007fte\u001b[A\u001b[D_");
    input.write("\u001b[200~abc\u001b[201~\n");
    expect(await result).toBe("kiste_abc");
  });

  test("Strg+C bricht ab und stellt den Terminalmodus wieder her", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("kis\u0003");
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(input.raw).toEqual([true, false]);
  });

  test("Strg+D bricht nur auf leerer Eingabe ab", async () => {
    const empty = terminal();
    const first = readSecret(empty, writer(), "");
    empty.write("\u0004");
    await expect(first).rejects.toMatchObject({ code: "cancelled" });

    const filled = terminal();
    const second = readSecret(filled, writer(), "");
    filled.write("ab\u0004c\n");
    expect(await second).toBe("abc");
  });

  test("ein geschlossenes Terminal bricht ab, statt ewig zu warten", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.end();
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(input.raw).toEqual([true, false]);
  });

  test("leere Eingabe ist ein Aufruffehler", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("\r");
    await expect(result).rejects.toMatchObject({ code: "usage" });
  });
});
