// Aufbereitung von Text für die Anzeige: JSON einrücken und in Zeilen teilen.
import type { TextLanguage } from "@/lib/text-source";

/**
 * So viele Zeilen zeigt der Viewer höchstens. Jede Zeile ist ein Element im Dokument; bei Hunderttausenden
 * (eine Million Zeilenumbrüche in 1 MB, ein langes Zahlen-Array in eingerücktem JSON) stünde die Seite still.
 */
export const MAX_LINES = 30_000;

/**
 * Bis zu dieser Länge wird Text eingefärbt. Jeder Token ist ein Element im Dokument, und 512 KB Quelltext ergeben
 * 100 000 bis 200 000 davon; darüber bleibt der Text ohne Farbe, aber flüssig.
 */
export const HIGHLIGHT_MAX_CHARS = 256 * 1024;
/**
 * Bis zu dieser Länge wird Markdown gerendert. Das Parsen läuft in einem Zug, ohne Luft für die Oberfläche, und
 * kostet gut 3 ms je KB: 1 MB sind sieben Sekunden Stillstand. Darüber gibt es den Quelltext.
 */
export const MARKDOWN_MAX_CHARS = 128 * 1024;

/** Tiefer als so viele Ebenen rückt die Einrückung nicht weiter ein: Sonst wächst ein tief verschachtelter Text quadratisch. */
const MAX_INDENT_DEPTH = 32;
/** Länger als das Dreifache der Eingabe (mindestens 1 MB) darf der eingerückte Text nicht werden. */
const MAX_GROWTH = 3;

// Zeichenkette (mit Escapes), Klammer, Komma, Doppelpunkt oder ein Wert (Zahl, true, false, null); Leerraum zwischen den Token fällt weg.
const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s"{}[\],:]+/g;

/**
 * Rückt einzeiliges JSON ein, wie `JSON.stringify(…, null, 2)` es täte; leere Objekte und Arrays bleiben
 * `{}` und `[]`. Alles andere bleibt, wie es ist (`undefined`): kein JSON, mehrzeilig (der Verfasser hat sich
 * schon etwas dabei gedacht) oder zu lang.
 *
 * Es wird der Text umgebrochen, nicht der Wert neu geschrieben: Zahlen wie `12345678901234567890` (Seeds in
 * ComfyUI-Workflows), Schlüsselreihenfolge, doppelte Schlüssel und Escapes bleiben exakt erhalten, was
 * `JSON.parse` und `JSON.stringify` verändern würden.
 */
export function reindentJson(text: string): string | undefined {
  const source = text.trim();
  if (!/^[{[]/.test(source) || /[\r\n]/.test(source)) return undefined;
  try {
    JSON.parse(source);
  } catch {
    return undefined;
  }

  const maxLength = Math.max(source.length, 1024 * 1024) * MAX_GROWTH;
  const newline = (depth: number) => `\n${"  ".repeat(Math.min(depth, MAX_INDENT_DEPTH))}`;
  let out = "";
  let depth = 0;
  let justOpened = false;
  for (const [token = ""] of source.matchAll(JSON_TOKEN)) {
    if (token === "}" || token === "]") {
      depth--;
      // Ein leerer Behälter bleibt in einer Zeile.
      out += justOpened ? token : newline(depth) + token;
      justOpened = false;
    } else {
      if (justOpened) out += newline(depth);
      justOpened = token === "{" || token === "[";
      if (justOpened) depth++;
      out += token === "," ? `,${newline(depth)}` : token === ":" ? ": " : token;
    }
    if (out.length > maxLength) return undefined;
  }
  return out;
}

/** Die Zeilen eines Textes; `more` sagt, ob nach den ersten `max` noch welche folgen. Zeilenenden: `\n`, `\r\n`, `\r`. */
export function splitLines(text: string, max = MAX_LINES): { lines: string[]; more: boolean } {
  const lines: string[] = [];
  const ending = /\r\n|\r|\n/g;
  let start = 0;
  while (lines.length < max) {
    const match = ending.exec(text);
    if (!match) {
      // Ein Zeilenende am Schluss beginnt keine weitere Zeile.
      if (start < text.length) lines.push(text.slice(start));
      return { lines, more: false };
    }
    lines.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  return { lines, more: start < text.length };
}

/** Text in der Form, in der er angezeigt wird: Zeilen, und ob welche fehlen (Obergrenze `MAX_LINES`). */
export function prepareText(text: string, language: TextLanguage) {
  const shown = language === "json" ? (reindentJson(text) ?? text) : text;
  return { ...splitLines(shown), text: shown };
}
