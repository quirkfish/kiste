// Markdown as plain text for lists (ADR 0029, section 2: "shortened to plain text in lists"), e.g. a project's
// description on the start page. No parser and no React: the markup characters are dropped, the text stays. The result
// is text, not HTML; React sets it as text, so raw HTML in the Markdown shows up as characters at most.

/**
 * Characters no rule may read as markup (escaped characters such as `\*`, the content of code) are kept as characters
 * from Unicode's private use area (U+E000 plus ASCII code) during the replacements; at the end they are restored.
 */
const PUNCTUATION = /[!-/:-@[-`{-~]/g;
const HIDDEN = /[-]/g;
const hideChar = (char: string) => String.fromCharCode(0xe000 + char.charCodeAt(0));
const hideAll = (text: string) => text.replace(PUNCTUATION, hideChar);
const reveal = (char: string) => String.fromCharCode(char.charCodeAt(0) - 0xe000);

const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** Fenced code blocks (``` or ~~~, with language); without a closing fence the block runs to the end. */
const FENCED =
  /^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n?([\s\S]*?)(?:^[ \t]{0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;
const INLINE_CODE = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

// Rules for a single line; `[ \t]` instead of `\s` so none reaches across the line end.
const QUOTE = /^[ \t]{0,3}(?:>[ \t]?)+/;
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)|[ \t]+#+[ \t]*$/g;
const RULE_LINE = /^[ \t]{0,3}([-*_=])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE_SEPARATOR = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*(?::?-+:?[ \t]*)?$/;
const BULLET = /^[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?/;
const ORDERED = /^[ \t]*(\d{1,9})[.)][ \t]+(?:\[[ xX]\][ \t]+)?/;
const FOOTNOTE_DEFINITION = /^[ \t]{0,3}\[\^[^\]]+\]:[ \t]*/;
const LINK_DEFINITION = /^[ \t]{0,3}\[[^\]]+\]:[ \t]*\S+.*$/;
const CELL_BORDER = /[ \t]*\|[ \t]*/g;

/** The URL of a link or image, also with one level of parentheses inside (`https://de.wikipedia.org/wiki/A_(B)`). */
const TARGET = String.raw`\((?:[^()\n]|\([^()\n]*\))*\)`;
const INLINE_RULES: readonly [RegExp, string][] = [
  // Footnote references.
  [/\[\^[^\]]+\]/g, ""],
  // Images (alt text), links (link text) and reference links.
  [new RegExp(String.raw`!\[([^\]]*)\]${TARGET}`, "g"), "$1"],
  [new RegExp(String.raw`\[([^\]]*)\]${TARGET}`, "g"), "$1"],
  [/\[([^\]]+)\]\[[^\]]*\]/g, "$1"],
  // Autolinks <https://…> keep their URL.
  [/<((?:https?|mailto):[^>\s]+)>/gi, "$1"],
];
/** Emphasis; underscores only at word boundaries (snake_case stays). Nested ones resolve over several passes. */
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
 * The blocks line by line: headings, quotes, rules, lists, footnotes and tables lose their characters, link definitions
 * are dropped entirely.
 * A number with a dot at the start of a line is only a list if no line of running text precedes it or it starts with 1
 * (CommonMark: only `1.` interrupts a paragraph); otherwise it stays text ("published in\n2019. Since then …").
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
      // A footnote keeps its text (it stands at the end, as in rendered Markdown), a link definition is dropped.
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
/** Characters as seen (graphemes: an emoji, a "ü" made of u and diaeresis); code points without `Intl.Segmenter`. */
const graphemes = (text: string) =>
  segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : Array.from(text);

/**
 * Markdown as single-line plain text: markup removed, line breaks and whitespace collapsed to single spaces, text in NFC.
 * With `maxLength`, shortened to at most that many characters (graphemes; an emoji counts as one and is never cut), at a
 * word boundary if one lies in the second half, with "…" at the end (counted).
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
