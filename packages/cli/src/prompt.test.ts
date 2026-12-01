import { PassThrough, Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { type Input, readSecret } from "./prompt.ts";

const writer = () => {
  const chunks: string[] = [];
  return { write: (s: string) => chunks.push(s), text: () => chunks.join("") };
};

/** A terminal: stdin with `isTTY` and a raw mode switch that is recorded. */
function terminal() {
  const input = new PassThrough() as PassThrough & Input & { raw: boolean[] };
  input.isTTY = true;
  input.raw = [];
  input.setRawMode = (mode) => input.raw.push(mode);
  return input;
}

describe("without a terminal (pipe)", () => {
  test("reads the first line, without a prompt", async () => {
    const prompt = writer();
    const secret = await readSecret(Readable.from(["kiste_abc\nrest\n"]), prompt, "Token: ");
    expect(secret).toBe("kiste_abc");
    expect(prompt.text()).toBe("");
  });

  test("without a line ending, with CRLF and across several chunks", async () => {
    expect(await readSecret(Readable.from(["kiste_abc"]), writer(), "")).toBe("kiste_abc");
    expect(await readSecret(Readable.from(["  kiste_abc\r\n"]), writer(), "")).toBe("kiste_abc");
    expect(await readSecret(Readable.from(["kis", "te_", "abc\n"]), writer(), "")).toBe(
      "kiste_abc",
    );
  });

  test("empty input is a usage error", async () => {
    await expect(readSecret(Readable.from([]), writer(), "")).rejects.toMatchObject({
      code: "usage",
    });
    await expect(readSecret(Readable.from(["  \n"]), writer(), "")).rejects.toMatchObject({
      code: "usage",
    });
  });
});

describe("on a terminal", () => {
  test("raw mode, prompt on the prompt channel, input without echo", async () => {
    const input = terminal();
    const prompt = writer();
    const result = readSecret(input, prompt, "Token: ");
    input.write("kiste_ab");
    input.write("c\r");
    expect(await result).toBe("kiste_abc");
    expect(input.raw).toEqual([true, false]);
    // The token never appears in what is written to the screen: only the prompt and a line break.
    expect(prompt.text()).toBe("Token: \n");
  });

  test("backspace, arrow keys and bracketed paste", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("kisX\u007fte\u001b[A\u001b[D_");
    input.write("\u001b[200~abc\u001b[201~\n");
    expect(await result).toBe("kiste_abc");
  });

  test("Ctrl+C cancels and restores the terminal mode", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("kis\u0003");
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(input.raw).toEqual([true, false]);
  });

  test("Ctrl+D cancels only on empty input", async () => {
    const empty = terminal();
    const first = readSecret(empty, writer(), "");
    empty.write("\u0004");
    await expect(first).rejects.toMatchObject({ code: "cancelled" });

    const filled = terminal();
    const second = readSecret(filled, writer(), "");
    filled.write("ab\u0004c\n");
    expect(await second).toBe("abc");
  });

  test("a closed terminal cancels instead of waiting forever", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.end();
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(input.raw).toEqual([true, false]);
  });

  test("empty input is a usage error", async () => {
    const input = terminal();
    const result = readSecret(input, writer(), "");
    input.write("\r");
    await expect(result).rejects.toMatchObject({ code: "usage" });
  });
});
