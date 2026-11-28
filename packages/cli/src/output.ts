// Alle Ausgaben der CLI laufen hier durch. Drei Regeln:
// - Mit `--json` ist stdout genau ein JSON-Dokument, auch bei Fehlern (`{"error": {"code", "message"}}`, wie die API,
//   dazu `serverCode`, wenn der Server einen Fehlercode schickte, und `details`, wenn der Fehler Daten trägt);
//   stderr bleibt leer, damit stdout und stderr zusammengelesen (`2>&1`) parsebar bleiben.
// - Das Token steht nie in einer Ausgabe: Jeder Text läuft vor dem Schreiben durch `redact`, auch wenn eine Meldung
//   (Netzwerkfehler, Serverantwort) es doch enthielte.
// - Kein Text steuert das Terminal: Danach läuft jeder Text für Menschen durch `escapeControl` (ESC, andere Steuer-,
//   Zero-Width- und Richtungszeichen erscheinen sichtbar als `\x1b`, `\u202e`), denn Meldungen des Servers, Namen,
//   Pfade und Kommentare stammen von anderen. Mit `--json` stehen die versteckenden Zeichen als `\uXXXX` im Text.
import type { CliError } from "./errors.ts";
import { escapeControl, escapeJsonText } from "./format.ts";

export type Writer = { write(chunk: string): unknown };

export type Output = {
  /** Merkt sich ein Geheimnis, das nie ausgegeben werden darf. */
  addSecret(secret: string): void;
  /** Ergebnis des Befehls: mit `--json` das JSON-Dokument, sonst der Text (nicht mit `--quiet`). */
  result(data: unknown, human: string): void;
  /** Hinweis oder Warnung für Menschen auf stderr (nicht mit `--quiet`, nie mit `--json`). */
  note(text: string): void;
  /** Warnung, die in keiner Betriebsart fehlen darf (auch `--json`, `--quiet`): immer eine Zeile auf stderr. */
  alert(text: string): void;
  /** Fehler, immer: mit `--json` als JSON auf stdout, sonst `kiste: …` auf stderr. */
  error(err: CliError): void;
};

export const REDACTED = "[redacted]";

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
    // Längere zuerst: Ist ein Geheimnis Teil eines anderen, bliebe sonst ein Rest übrig.
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
      result = result.replaceAll(secret, REDACTED);
      // In JSON-Text steht es evtl. maskiert (Anführungszeichen, Backslash, Unicode).
      result = result.replaceAll(JSON.stringify(secret).slice(1, -1), REDACTED);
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
        // `serverCode` und `details` nur, wenn es sie gibt (JSON.stringify lässt `undefined` weg).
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
