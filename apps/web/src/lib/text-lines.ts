// Preparing text for display: indenting JSON and splitting it into lines; plus the line selection for comments.
import type { LinesAnchor } from "@/lib/pins";
import type { TextLanguage } from "@/lib/text-source";

/**
 * The viewer shows at most this many lines. Every line is an element in the document; with hundreds of thousands (a
 * million line breaks in 1 MB, a long number array in indented JSON) the page would freeze.
 */
export const MAX_LINES = 30_000;

/**
 * Text up to this length is highlighted. Every token is an element in the document, and 512 KB of source yield 100,000 to
 * 200,000 of them; beyond that the text stays uncoloured but smooth.
 */
export const HIGHLIGHT_MAX_CHARS = 256 * 1024;
/**
 * Markdown up to this length is rendered. Parsing runs in one go, with no breathing room for the UI, and costs a good
 * 3 ms per KB: 1 MB is seven seconds of freeze. Beyond that the source is shown.
 */
export const MARKDOWN_MAX_CHARS = 128 * 1024;

/** Indentation stops growing beyond this many levels: otherwise deeply nested text grows quadratically. */
const MAX_INDENT_DEPTH = 32;
/** The indented text may not grow beyond three times the input (at least 1 MB). */
const MAX_GROWTH = 3;

// String (with escapes), bracket, comma, colon or a value (number, true, false, null); whitespace between tokens is dropped.
const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|[{}[\],:]|[^\s"{}[\],:]+/g;

/**
 * Indents single-line JSON as `JSON.stringify(…, null, 2)` would; empty objects and arrays stay `{}` and `[]`. Everything
 * else stays as it is (`undefined`): not JSON, multi-line (the author had something in mind) or too long.
 *
 * The text is re-wrapped, the value is not rewritten: numbers like `12345678901234567890` (seeds in ComfyUI workflows),
 * key order, duplicate keys and escapes are preserved exactly, which `JSON.parse` and `JSON.stringify` would change.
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
      // An empty container stays on one line.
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

/** The lines of a text; `more` says whether more follow after the first `max`. Line endings: `\n`, `\r\n`, `\r`. */
export function splitLines(text: string, max = MAX_LINES): { lines: string[]; more: boolean } {
  const lines: string[] = [];
  const ending = /\r\n|\r|\n/g;
  let start = 0;
  while (lines.length < max) {
    const match = ending.exec(text);
    if (!match) {
      // A line ending at the end does not start another line.
      if (start < text.length) lines.push(text.slice(start));
      return { lines, more: false };
    }
    lines.push(text.slice(start, match.index));
    start = match.index + match[0].length;
  }
  return { lines, more: start < text.length };
}

/** Text in the form in which it is displayed: lines, and whether some are missing (limit `MAX_LINES`). */
export function prepareText(text: string, language: TextLanguage) {
  const shown = language === "json" ? (reindentJson(text) ?? text) : text;
  return { ...splitLines(shown), text: shown };
}

/**
 * The maximum number of characters of a line anchor's quote (`ANCHOR_QUOTE_MAX_LENGTH` in core; loading it would bring
 * Zod into the page, a test keeps both equal).
 */
export const QUOTE_MAX_LENGTH = 500;

/** The selected lines (1-based, `from` to `to`) and the one where the selection started: it grows and shrinks from there. */
export type LineSelection = { from: number; to: number; anchor: number };

/**
 * The selection after a click on line number `line`: a click selects the line (the same one again clears the
 * selection), a shift-click (`extend`) spans a range from the line selected first to here.
 */
export function selectLine(
  current: LineSelection | undefined,
  line: number,
  extend: boolean,
): LineSelection | undefined {
  if (extend && current) {
    return {
      anchor: current.anchor,
      from: Math.min(current.anchor, line),
      to: Math.max(current.anchor, line),
    };
  }
  if (!extend && current?.from === line && current.to === line) return undefined;
  return { anchor: line, from: line, to: line };
}

/**
 * The marked text of lines `from` to `to` (1-based) as a quote: without empty lines before and after, the first line's
 * indentation stays; shortened to `QUOTE_MAX_LENGTH` characters. `undefined` if nothing is left (the quote must not be
 * empty).
 */
export function quoteOf(lines: readonly string[], from: number, to: number): string | undefined {
  const picked = lines.slice(from - 1, to);
  const first = picked.findIndex((line) => line.trim() !== "");
  if (first < 0) return undefined;
  const last = picked.findLastIndex((line) => line.trim() !== "");
  const text = picked
    .slice(first, last + 1)
    .join("\n")
    .trimEnd();
  return text.length > QUOTE_MAX_LENGTH ? `${text.slice(0, QUOTE_MAX_LENGTH - 1)}…` : text;
}

/** The anchor for the selected lines: `to` only for several, `quote` only when text is marked. */
export function linesAnchor(
  lines: readonly string[],
  { from, to }: Pick<LineSelection, "from" | "to">,
): LinesAnchor {
  const quote = quoteOf(lines, from, to);
  return { kind: "lines", from, ...(to > from && { to }), ...(quote && { quote }) };
}
