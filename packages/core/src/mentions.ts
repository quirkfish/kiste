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
const CONTINUES = /^(?:[/.][\p{L}\p{N}]|@)/u;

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
    if (CONTINUES.test(text.slice(end))) continue;
    const name = word.replace(/-+$/, "");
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

/** Handles mentioned in a comment (Markdown), lowercase, without duplicates, in reading order. */
export function mentionedHandles(markdown: string): string[] {
  const handles = new Set<string>();
  for (const node of mentionTextNodes(parseMarkdown(markdown))) {
    for (const mention of mentionsInText(node.value ?? "")) handles.add(mention.handle);
  }
  return [...handles];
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
  const inText = mentionTextNodes(parseMarkdown(text)).some(
    (node) => (node.position?.start.offset ?? 0) <= at && at < (node.position?.end.offset ?? 0),
  );
  return inText ? { start: at, prefix } : null;
}
