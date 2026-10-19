// Das Token einlesen, ohne dass es auf dem Bildschirm oder in der Shell-History landet.
import { CliError, usageError } from "./errors.ts";
import type { Writer } from "./output.ts";

export type Input = NodeJS.ReadableStream & {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
};

// Escape-Folgen (Pfeiltasten, Einfügen in Klammern `ESC [ 200 ~`), die im Rohmodus als Zeichen ankommen.
// biome-ignore lint/suspicious/noControlCharactersInRegex: ESC ist genau das Zeichen, nach dem gesucht wird.
const ESCAPE_SEQUENCE = /\u001b\[[0-9;]*[A-Za-z~]/g;

/**
 * Liest ein Geheimnis. An einem Terminal im Rohmodus ohne Echo, mit `label` als Eingabeaufforderung auf `prompt`
 * (stderr, damit stdout sauber bleibt). Sonst, etwa bei `printf %s "$TOKEN" | kiste login …`, die erste Zeile der
 * Eingabe ohne Aufforderung. Leere Eingabe ist ein Fehler.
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
        // Strg+C (im Rohmodus kein Signal) und Strg+D auf leerer Eingabe brechen ab.
        if (char === "\u0003" || (char === "\u0004" && !value)) {
          return finish(() => reject(new CliError("cancelled", "Cancelled")));
        }
        if (char === "\u007f" || char === "\b") value = [...value].slice(0, -1).join("");
        else if (char >= " ") value += char;
      }
    };
    // Wird das Terminal geschlossen, ohne dass der Promise endet, beendet Node den Prozess mit Code 13.
    const onEnd = () => finish(() => reject(new CliError("cancelled", "Input closed")));
    prompt.write(label);
    input.setEncoding("utf8");
    input.setRawMode?.(true);
    input.resume();
    input.on("data", onData);
    input.on("end", onEnd);
  });
}
