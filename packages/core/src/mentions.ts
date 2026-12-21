// @mentions in comments (F-50): one parser for server and web. The server uses it to store whom a comment mentions
// (`comment_mentions`, open feedback), the web UI highlights the same places and suggests names while typing. Both read
// the text as Markdown with GFM (like `react-markdown` with `remark-gfm` in the web UI): an `@` in code, in links
// (including autolinked addresses like `https://…` and `name@host.org`), images, definitions and raw HTML is not a
// mention.
//
// Browser-safe like `index.ts`, but its own entry point (`@kiste/core/mentions`): the Markdown parser (micromark with
// GFM, about 100 KB) belongs to the comments and the Markdown viewer in the web UI, not to what every page loads.
// Re-exported via `index.ts`, it would end up in the chunk shared by all pages.
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { HANDLE_MAX_LENGTH, HANDLE_PATTERN } from "./index.ts";

/** A node of the Markdown syntax tree (mdast), only with the fields mentions need. */
export type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/**
 * Nodes under which `@handle` stays text: code (block and span), links including their text (no link in a link; plus
 * the addresses and e-mail addresses GFM recognizes), images, definitions, footnote references and raw HTML.
 */
export const MENTION_FREE_NODES: ReadonlySet<string> = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "definition",
  "footnoteReference",
]);

/** A mention in a piece of text: `start`/`end` span `@` and the handle as written; `handle` lowercase. */
export type MentionMatch = { handle: string; start: number; end: number };

/**
 * An `@` at the start of a word (not inside words, e-mail addresses, `a.@b`, `@@b`, `a-@b`) and everything belonging to
 * the word after it; the handle must be the whole word (no falling back to a part).
 */
const WORD = /(?<![\p{L}\p{N}_.@-])@([\p{L}\p{N}_-]*)/gu;
/**
 * What directly follows the word and turns it into something else: `/name` (package name like `@kiste/core`, path),
 * `.name` (domain, file like `@host.org`) or another `@` (`@name@host`). Punctuation like `.`, `,`, `)` only ends it.
 */
const CONTINUES = /(?:[/.][\p{L}\p{N}]|@)/uy;

/**
 * Mentions in a piece of text without Markdown (the value of a text node): `@` at the start of a word, followed by
 * exactly one handle (`HANDLE_PATTERN`, case-insensitive, at most `HANDLE_MAX_LENGTH` characters). Trailing hyphens do
 * not belong to it (`@alex-` is `@alex`); any other character that cannot be part of a handle (`@foo-bar_x`,
 * `@foo--bar`, `@alexäx`) makes the whole word invalid instead of falling back to a start like `@foo`.
 */
export function mentionsInText(text: string): MentionMatch[] {
  const found: MentionMatch[] = [];
  for (const match of text.matchAll(WORD)) {
    const word = match[1] ?? "";
    const end = match.index + 1 + word.length;
    // Sticky at `end` instead of a test on `text.slice(end)`: one copy of the rest per `@` is quadratic.
    CONTINUES.lastIndex = end;
    if (CONTINUES.test(text)) continue;
    // A loop: `/-+$/` is quadratic on long runs of hyphens.
    let length = word.length;
    while (length > 0 && word[length - 1] === "-") length--;
    const name = word.slice(0, length);
    const handle = name.toLowerCase();
    if (handle.length === 0 || handle.length > HANDLE_MAX_LENGTH || !HANDLE_PATTERN.test(handle)) {
      continue;
    }
    found.push({ handle, start: match.index, end: match.index + 1 + name.length });
  }
  return found;
}

/** Markdown as in the web UI (`react-markdown` with `remark-gfm`): CommonMark and GFM, without further plugins. */
export function parseMarkdown(markdown: string): MarkdownNode {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

/** The text nodes of a tree in which mentions count (not under `MENTION_FREE_NODES`), in reading order. */
export function mentionTextNodes(tree: MarkdownNode): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  const visit = (node: MarkdownNode) => {
    if (node.type === "text") nodes.push(node);
    else if (!MENTION_FREE_NODES.has(node.type)) node.children?.forEach(visit);
  };
  visit(tree);
  return nodes;
}

/**
 * Up to this many characters a comment is parsed as Markdown to find its mentions; above it `blankMentionFree` stands in
 * for the tree. micromark is superlinear on some inputs and overflows the stack on deep nesting: 20,000 characters of
 * `"1. "` took seconds and a stack overflow (S-19 of #8); at this length the worst known input takes well under 100 ms.
 */
export const MENTION_MARKDOWN_MAX_LENGTH = 1000;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The text with what cannot hold a mention replaced by spaces (same length and line breaks): an approximation of
 * `mentionTextNodes` in linear time, for long comments. Blanked are fenced and indented code blocks, code spans,
 * autolinks and raw HTML (`<…>` within a line) and every word (up to whitespace) that contains `](` or `://` or starts
 * with `www.`: links and URLs; also `_` at the edge of a word (emphasis). Unlike the tree, a link text with spaces is
 * blanked only in its last word.
 */
export function blankMentionFree(markdown: string): string {
  const chars = markdown.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (chars[i] !== "\n") chars[i] = " ";
  };
  // Code blocks, line by line. An indented line is code only after a blank line or more code (it cannot interrupt a
  // paragraph).
  let fence: string | undefined;
  let previous: "blank" | "code" | "text" = "blank";
  let pos = 0;
  for (const line of markdown.split("\n")) {
    const end = pos + line.length;
    const marker = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      blank(pos, end);
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      previous = "code";
    } else if (marker) {
      fence = marker;
      blank(pos, end);
      previous = "code";
    } else if (line.trim() === "") {
      previous = "blank";
    } else if (/^(?: {4}|\t)/.test(line) && previous !== "text") {
      blank(pos, end);
      previous = "code";
    } else {
      previous = "text";
    }
    pos = end + 1;
  }
  // Code spans: a run of backticks up to the next run of the same length.
  const runs: { start: number; end: number }[] = [];
  for (let i = 0; i < chars.length; ) {
    if (chars[i] !== "`") {
      i++;
      continue;
    }
    const start = i;
    while (chars[i] === "`") i++;
    runs.push({ start, end: i });
  }
  const byLength = new Map<number, number[]>();
  runs.forEach((run, index) => {
    const length = run.end - run.start;
    const same = byLength.get(length);
    if (same) same.push(index);
    else byLength.set(length, [index]);
  });
  const next = new Map<number, number>();
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    if (!run) continue;
    const length = run.end - run.start;
    const same = byLength.get(length) ?? [];
    let at = next.get(length) ?? 0;
    while (at < same.length && (same[at] ?? 0) <= index) at++;
    next.set(length, at);
    const close = same[at];
    const closing = close === undefined ? undefined : runs[close];
    if (close === undefined || !closing) continue;
    blank(run.start, closing.end);
    index = close;
  }
  // Raw HTML and autolinks within a line.
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "<") continue;
    let j = i + 1;
    while (j < chars.length && chars[j] !== ">" && chars[j] !== "\n" && chars[j] !== "<") j++;
    if (chars[j] === ">") blank(i, j + 1);
    i = j - 1;
  }
  // `_` at the edge of a word is emphasis (`_@anna_`), not part of a handle; inside a word (`snake_case`) it stays.
  const wordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] !== "_") continue;
    let j = i;
    while (chars[j] === "_") j++;
    if (!wordChar(chars[i - 1]) || !wordChar(chars[j])) blank(i, j);
    i = j - 1;
  }
  // Links and URLs, word by word.
  for (let i = 0; i < chars.length; ) {
    if (/\s/.test(chars[i] ?? "")) {
      i++;
      continue;
    }
    let j = i;
    while (j < chars.length && !/\s/.test(chars[j] ?? "")) j++;
    const word = chars.slice(i, j).join("");
    if (word.includes("](") || word.includes("://") || word.startsWith("www.")) blank(i, j);
    i = j;
  }
  return chars.join("");
}

/** Handles mentioned in a comment (Markdown), lowercase, without duplicates, in reading order. */
export function mentionedHandles(markdown: string): string[] {
  // Most comments mention nobody: no parse at all.
  if (!markdown.includes("@")) return [];
  const handles = new Set<string>();
  const texts = mentionTexts(markdown);
  for (const text of texts) {
    for (const mention of mentionsInText(text)) handles.add(mention.handle);
  }
  return [...handles];
}

/**
 * The texts in which mentions count: the values of `mentionTextNodes`, or for a long text (or one micromark cannot
 * parse) the whole of `blankMentionFree`.
 */
function mentionTexts(markdown: string): string[] {
  if (markdown.length <= MENTION_MARKDOWN_MAX_LENGTH) {
    try {
      return mentionTextNodes(parseMarkdown(markdown)).map((node) => node.value ?? "");
    } catch {
      // Stack overflow on deep nesting; the approximation below has no recursion.
    }
  }
  return [blankMentionFree(markdown)];
}

/** A started mention: `start` is the position of the `@`, `prefix` the text after it up to the cursor. */
export type MentionTrigger = { start: number; prefix: string };

/** An `@` at the start of a word (like `mentionsInText`), followed by letters, digits and hyphens up to the cursor. */
const TRIGGER = /(?<![\p{L}\p{N}_.@-])@([a-z0-9-]*)$/iu;

/**
 * Is the cursor (`caret`) in a started mention? Then the result says where it begins and what is typed already; a
 * single `@` counts too. As with finished mentions, not in code, links and addresses: the `@` must be in a text node
 * that carries mentions (the whole text counts, including a closing backtick after the cursor). Otherwise `null`.
 */
export function mentionTrigger(text: string, caret: number): MentionTrigger | null {
  const match = TRIGGER.exec(text.slice(0, caret));
  const prefix = match?.[1];
  if (!match || prefix === undefined || prefix.length > HANDLE_MAX_LENGTH) return null;
  const at = match.index;
  return inMentionText(text, at) ? { start: at, prefix } : null;
}

/** Is the `@` at `at` in a text node that carries mentions? Like `mentionedHandles`, long texts without the tree. */
function inMentionText(text: string, at: number): boolean {
  if (text.length <= MENTION_MARKDOWN_MAX_LENGTH) {
    try {
      return mentionTextNodes(parseMarkdown(text)).some(
        (node) => (node.position?.start.offset ?? 0) <= at && at < (node.position?.end.offset ?? 0),
      );
    } catch {
      // As in `mentionTexts`.
    }
  }
  return blankMentionFree(text)[at] === "@";
}
