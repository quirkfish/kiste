// All CLI output goes through here. Three rules:
// - With `--json`, stdout is exactly one JSON document, errors included (`{"error": {"code", "message"}}`, like the API,
//   plus `serverCode` if the server sent an error code and `details` if the error carries data); stderr stays empty, so
//   that stdout and stderr read together (`2>&1`) stay parseable.
// - The token never appears in any output: every text goes through `redact` before it is written, even if a message
//   (network error, server response) did contain it.
// - No text controls the terminal: after that, every text for humans goes through `escapeControl` (ESC, other control,
//   zero-width and direction characters show up visibly as `\x1b`, `‮`), because server messages, names, paths and
//   comments come from others. With `--json` the hiding characters appear as `\uXXXX` in the text.
import type { CliError } from "./errors.ts";
import { escapeControl, escapeJsonText } from "./format.ts";

export type Writer = { write(chunk: string): unknown };

export type Output = {
  /** Registers a secret that must never be printed. */
  addSecret(secret: string): void;
  /** The command's result: with `--json` the JSON document, otherwise the text (not with `--quiet`). */
  result(data: unknown, human: string): void;
  /** A hint or warning for humans on stderr (not with `--quiet`, never with `--json`). */
  note(text: string): void;
  /** A warning that must not be missing in any mode (`--json`, `--quiet` included): always one line on stderr. */
  alert(text: string): void;
  /** An error, always: with `--json` as JSON on stdout, otherwise `kiste: …` on stderr. */
  error(err: CliError): void;
};

export const REDACTED = "[redacted]";

/**
 * Below this length a secret is only replaced where it stands alone (not inside a longer word of token characters). A
 * real token is far longer; a short one (a typo in `KISTE_TOKEN`, a test value) would otherwise turn every occurrence of
 * a few common letters in the output into `[redacted]`.
 */
export const SHORT_SECRET = 16;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces `secret` in `text`; a short one only as a whole word of token characters `[A-Za-z0-9_-]`. */
function replaceSecret(text: string, secret: string): string {
  if (secret.length >= SHORT_SECRET) return text.replaceAll(secret, REDACTED);
  return text.replace(
    new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(secret)}(?![A-Za-z0-9_-])`, "g"),
    REDACTED,
  );
}

export function createOutput(options: {
  stdout: Writer;
  stderr: Writer;
  json: boolean;
  quiet: boolean;
}): Output {
  const { stdout, stderr, json, quiet } = options;
  const secrets = new Set<string>();

  function redact(text: string): string {
    let result = text;
    // Longer ones first: if one secret is part of another, a remainder would otherwise be left.
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
      result = replaceSecret(result, secret);
      // In JSON text it may appear escaped (quotes, backslash, Unicode).
      result = replaceSecret(result, JSON.stringify(secret).slice(1, -1));
    }
    return result;
  }

  return {
    addSecret(secret) {
      if (secret) secrets.add(secret);
    },
    result(data, human) {
      if (json) stdout.write(`${escapeJsonText(redact(JSON.stringify(data, null, 2)))}\n`);
      else if (!quiet) stdout.write(`${escapeControl(redact(human), true)}\n`);
    },
    note(text) {
      if (!json && !quiet) stderr.write(`${escapeControl(redact(text), false)}\n`);
    },
    alert(text) {
      stderr.write(`${escapeControl(redact(`kiste: ${text}`), false)}\n`);
    },
    error(err) {
      if (json) {
        // `serverCode` and `details` only if they exist (JSON.stringify drops `undefined`).
        const document = JSON.stringify(
          {
            error: {
              code: err.code,
              message: err.message,
              serverCode: err.serverCode,
              details: err.details,
            },
          },
          null,
          2,
        );
        stdout.write(`${escapeJsonText(redact(document))}\n`);
      } else {
        stderr.write(`${escapeControl(redact(`kiste: ${err.message}`), false)}\n`);
      }
    },
  };
}
