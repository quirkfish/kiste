// Reads the token without it showing up on screen or in the shell history.
import { CliError, usageError } from "./errors.ts";
import type { Writer } from "./output.ts";

export type Input = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
};

// Escape sequences (arrow keys, bracketed paste `ESC [ 200 ~`) that arrive as characters in raw mode.
// biome-ignore lint/suspicious/noControlCharactersInRegex: ESC is exactly the character being searched for.
const ESCAPE_SEQUENCE = /\u001b\[[0-9;]*[A-Za-z~]/g;

/**
 * Reads a secret. On a terminal in raw mode without echo, with `label` as the prompt on `prompt` (stderr, so that stdout
 * stays clean). Otherwise, e.g. with `printf %s "$TOKEN" | kiste login …`, the first line of input without a prompt.
 * Empty input is an error.
 */
export async function readSecret(input: Input, prompt: Writer, label: string): Promise<string> {
  const secret = (
    input.isTTY && input.setRawMode ? await readHidden(input, prompt, label) : await readLine(input)
  ).trim();
  if (!secret) throw usageError("No token given. Enter it at the prompt or pipe it to stdin.");
  return secret;
}

async function readLine(input: Input): Promise<string> {
  input.setEncoding("utf8");
  let text = "";
  for await (const chunk of input) {
    text += chunk;
    const end = text.indexOf("\n");
    if (end >= 0) return text.slice(0, end);
  }
  return text;
}

function readHidden(input: Input, prompt: Writer, label: string) {
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const finish = (done: () => void) => {
      input.removeListener("data", onData);
      input.removeListener("end", onEnd);
      input.setRawMode?.(false);
      input.pause();
      prompt.write("\n");
      done();
    };
    const onData = (chunk: string | Buffer) => {
      for (const char of String(chunk).replace(ESCAPE_SEQUENCE, "")) {
        if (char === "\r" || char === "\n") return finish(() => resolve(value));
        // Ctrl+C (no signal in raw mode) and Ctrl+D on empty input cancel.
        if (char === "\u0003" || (char === "\u0004" && !value)) {
          return finish(() => reject(new CliError("cancelled", "Cancelled")));
        }
        if (char === "\u007f" || char === "\b") value = [...value].slice(0, -1).join("");
        else if (char >= " ") value += char;
      }
    };
    // If the terminal is closed without the promise ending, Node exits the process with code 13.
    const onEnd = () => finish(() => reject(new CliError("cancelled", "Input closed")));
    prompt.write(label);
    input.setEncoding("utf8");
    input.setRawMode?.(true);
    input.resume();
    input.on("data", onData);
    input.on("end", onEnd);
  });
}
