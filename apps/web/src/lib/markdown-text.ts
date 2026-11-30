// Markdown als Klartext für Listen (ADR 0029, Abschnitt 2: „in Listen als Klartext gekürzt“), etwa die Beschreibung eines
// Projekts auf dem Start. Ohne Parser und ohne React: Die Zeichen der Auszeichnung fallen weg, der Text bleibt. Das Ergebnis
// ist Text, kein HTML; React setzt es als Text, rohes HTML im Markdown erscheint also höchstens als Zeichen.

/**
 * Zeichen, die keine Regel als Auszeichnung lesen darf (maskierte Zeichen wie `\*`, der Inhalt von Code), stehen während
 * der Ersetzungen als Zeichen aus dem privaten Bereich von Unicode (U+E000 plus ASCII-Code); am Ende stehen sie wieder da.
 */
const PUNCTUATION = /[!-/:-@[-`{-~]/g;
const HIDDEN = /[-]/g;
const hideChar = (char: string) => String.fromCharCode(0xe000 + char.charCodeAt(0));
const hideAll = (text: string) => text.replace(PUNCTUATION, hideChar);
const reveal = (char: string) => String.fromCharCode(char.charCodeAt(0) - 0xe000);

const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** Codeblöcke mit Zaun (``` oder ~~~, mit Sprache); ohne schließenden Zaun reicht der Block bis zum Ende. */
const FENCED =
  /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n?([\s\S]*?)(?:^[ \t]{0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;
const INLINE_CODE = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

// Regeln für eine Zeile; `[ \t]` statt `\s`, damit keine über das Zeilenende greift.
const QUOTE = /^[ \t]{0,3}(?:>[ \t]?)+/;
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)|[ \t]+#+[ \t]*$/g;
const RULE_LINE = /^[ \t]{0,3}([-*_=])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_SEPARATOR = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*(?::?-+:?[ \t]*)?$/;
const BULLET = /^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/;
const ORDERED = /^[ \t]*(\d{1,9})[.)][ \t]+(?:\[[ xX]\][ \t]+)?/;
const FOOTNOTE_DEFINITION = /^[ \t]{0,3}\[\^[^\]]+\]:[ \t]*/;
const LINK_DEFINITION = /^[ \t]{0,3}\[[^\]]+\]:[ \t]*\S+.*$/;
const CELL_BORDER = /[ \t]*\|[ \t]*/g;

/** Die Adresse eines Links oder Bilds, auch mit einer Ebene Klammern darin (`https://de.wikipedia.org/wiki/A_(B)`). */
const TARGET = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`;
const INLINE_RULES: readonly [RegExp, string][] = [
  // Fußnoten-Verweise.
  [/\[\^[^\]]+\]/g, ""],
  // Bilder (Alternativtext), Links (Linktext) und Referenz-Links.
  [new RegExp(String.raw`!\[([^\]]*)\]${TARGET}`, "g"), "$1"],
  [new RegExp(String.raw`\[([^\]]*)\]${TARGET}`, "g"), "$1"],
  [/\[([^\]]+)\]\[[^\]]*\]/g, "$1"],
  // Autolinks <https://…> behalten ihre Adresse.
  [/<((?:https?|mailto):[^>\s]+)>/gi, "$1"],
];
/** Hervorhebungen; Unterstriche nur an Wortgrenzen (snake_case bleibt). Verschachtelte lösen sich in mehreren Durchläufen. */
const EMPHASIS_RULES: readonly [RegExp, string][] = [
  [/(\*{1,3})(?=[^*\s])([^*]*?[^*\s])\1/g, "$2"],
  [/(^|[^\w])(_{1,3})(?=\S)(.*?\S)\2(?!\w)/g, "$1$3"],
  [/~~(?=\S)(.*?\S)~~/g, "$1"],
];

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g;
function decodeEntity(match: string, dec?: string, hex?: string, name?: string) {
  const code = dec ? Number(dec) : hex ? Number.parseInt(hex, 16) : undefined;
  if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  return (name && ENTITIES[name]) ?? match;
}

/**
 * Die Blöcke Zeile für Zeile: Überschriften, Zitate, Trennlinien, Aufzählungen, Fußnoten und Tabellen verlieren ihre
 * Zeichen, Link-Definitionen fallen ganz weg.
 * Eine Zahl mit Punkt am Zeilenanfang ist nur dann eine Liste, wenn davor keine Zeile Fließtext steht oder sie
 * mit 1 beginnt (CommonMark: Nur `1.` unterbricht einen Absatz); sonst bleibt sie Text („erschien\n2019. Seitdem …“).
 */
function stripBlocks(text: string) {
  const lines = text.split("\n");
  const hasTable = lines.some((line) => line.includes("|") && TABLE_SEPARATOR.test(line));
  let previous: "blank" | "list" | "text" = "blank";
  return lines
    .map((raw) => {
      let line = raw.replace(QUOTE, "");
      if (!line.trim()) {
        previous = "blank";
        return "";
      }
      if (RULE_LINE.test(line) || (hasTable && TABLE_SEPARATOR.test(line))) return "";
      // Eine Fußnote behält ihren Text (er steht wie im gerenderten Markdown am Ende), eine Link-Definition fällt weg.
      if (FOOTNOTE_DEFINITION.test(line)) line = line.replace(FOOTNOTE_DEFINITION, "");
      else if (LINK_DEFINITION.test(line)) return "";
      line = line.replace(HEADING, "");
      const ordered = line.match(ORDERED);
      if (BULLET.test(line)) {
        line = line.replace(BULLET, "");
        previous = "list";
      } else if (ordered && (previous !== "text" || ordered[1] === "1")) {
        line = line.replace(ORDERED, "");
        previous = "list";
      } else {
        previous = "text";
      }
      return hasTable && line.includes("|") ? line.replace(CELL_BORDER, " ") : line;
    })
    .join("\n");
}

const segmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;
/** Die Zeichen, wie man sie sieht (Grapheme: ein Emoji, ein „ü“ aus u und Trema); ohne `Intl.Segmenter` Code Points. */
const graphemes = (text: string) =>
  segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);

/**
 * Markdown als einzeiliger Klartext: Auszeichnung entfernt, Zeilenumbrüche und Leerraum zu je einem Leerzeichen, Text in
 * NFC. Mit `maxLength` gekürzt auf höchstens so viele Zeichen (Grapheme, ein Emoji zählt eins und wird nie zerschnitten),
 * an einer Wortgrenze, wenn eine in der zweiten Hälfte liegt, mit „…“ am Ende (zählt mit).
 */
export function markdownToPlainText(markdown: string, maxLength?: number): string {
  let text = markdown
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(ESCAPED, (_, char: string) => hideChar(char))
    .replace(FENCED, (_, _fence: string, code: string) => `\n${hideAll(code)}\n`)
    .replace(INLINE_CODE, (_, _ticks: string, code: string) => hideAll(code))
    .replace(HTML_COMMENT, "");
  text = stripBlocks(text);
  for (const [pattern, replacement] of INLINE_RULES) text = text.replace(pattern, replacement);
  for (let pass = 0; pass < 5; pass++) {
    const before = text;
    for (const [pattern, replacement] of EMPHASIS_RULES) text = text.replace(pattern, replacement);
    if (text === before) break;
  }
  text = text.replace(ENTITY, decodeEntity).replace(HIDDEN, reveal).replace(/\s+/g, " ").trim();

  if (maxLength === undefined) return text;
  const chars = graphemes(text);
  if (chars.length <= maxLength) return text;
  if (maxLength <= 0) return "";
  if (maxLength === 1) return "…";
  const cut = chars.slice(0, maxLength - 1);
  const space = cut.lastIndexOf(" ");
  const head = (space >= maxLength / 2 ? cut.slice(0, space) : cut).join("");
  return `${head.replace(/[\s.,;:!?-]+$/, "")}…`;
}
