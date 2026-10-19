// @Erwähnungen in Kommentaren (F-50): ein Parser für Server und Web. Der Server speichert damit, wen ein Kommentar
// erwähnt (`comment_mentions`, offenes Feedback), die Web-UI hebt dieselben Stellen hervor und bietet beim Tippen Namen
// an. Beide lesen den Text als Markdown mit GFM (wie `react-markdown` mit `remark-gfm` in der Web-UI): Ein `@` in Code,
// in Links (auch automatisch erkannten Adressen wie `https://…` und `name@host.de`), Bildern, Definitionen und rohem
// HTML ist keine Erwähnung.
//
// Browserfest wie `index.ts`, aber ein eigener Einstieg (`@kiste/core/mentions`): Der Markdown-Parser (micromark mit GFM,
// rund 100 KB) gehört in der Web-UI zu den Kommentaren und zum Markdown-Viewer, nicht in das, was jede Seite lädt. Über
// `index.ts` weitergereicht, landete er im gemeinsamen Chunk aller Seiten.
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { HANDLE_MAX_LENGTH, HANDLE_PATTERN } from "./index.ts";

/** Ein Knoten des Markdown-Syntaxbaums (mdast), nur mit den Feldern, die Erwähnungen brauchen. */
export type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/**
 * Knoten, unter denen `@handle` Text bleibt: Code (Block und Span), Links samt Text (kein Link im Link; dazu die von
 * GFM erkannten Adressen und E-Mail-Adressen), Bilder, Definitionen, Fußnoten-Verweise und rohes HTML.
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

/** Eine Erwähnung in einem Textstück: `start`/`end` umfassen `@` und Handle, wie es dasteht; `handle` klein. */
export type MentionMatch = { handle: string; start: number; end: number };

/**
 * Ein `@` am Wortanfang (nicht mitten in Wörtern, E-Mail-Adressen, `a.@b`, `@@b`, `a-@b`) und alles, was zum Wort
 * dahinter gehört; das Handle muss das ganze Wort sein (kein Zurückfallen auf einen Teil).
 */
const WORD = /(?<![\p{L}\p{N}_.@-])@([\p{L}\p{N}_-]*)/gu;
/**
 * Was direkt hinter dem Wort steht und es zu etwas anderem macht: `/name` (Paketname wie `@kiste/core`, Pfad), `.name`
 * (Domain, Datei wie `@host.de`) oder ein weiteres `@` (`@name@host`). Satzzeichen wie `.`, `,`, `)` beenden es nur.
 */
const CONTINUES = /^(?:[/.][\p{L}\p{N}]|@)/u;

/**
 * Erwähnungen in einem Textstück ohne Markdown (der Wert eines Textknotens): `@` am Wortanfang, dahinter genau ein
 * Handle (`HANDLE_PATTERN`, ohne Groß/klein, höchstens `HANDLE_MAX_LENGTH` Zeichen). Bindestriche am Ende gehören nicht
 * dazu (`@rainer-` ist `@rainer`); jedes andere Zeichen, das kein Handle sein kann (`@foo-bar_x`, `@foo--bar`,
 * `@raineräx`), macht das ganze Wort ungültig, statt auf einen Anfang wie `@foo` zurückzufallen.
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

/** Markdown wie in der Web-UI (`react-markdown` mit `remark-gfm`): CommonMark und GFM, ohne Plugins dazu. */
export function parseMarkdown(markdown: string): MarkdownNode {
  return fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

/** Die Textknoten eines Baums, in denen Erwähnungen zählen (nicht unter `MENTION_FREE_NODES`), in Lesereihenfolge. */
export function mentionTextNodes(tree: MarkdownNode): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  const visit = (node: MarkdownNode) => {
    if (node.type === "text") nodes.push(node);
    else if (!MENTION_FREE_NODES.has(node.type)) node.children?.forEach(visit);
  };
  visit(tree);
  return nodes;
}

/** Erwähnte Handles in einem Kommentar (Markdown), klein geschrieben, ohne Doppelte, in Lesereihenfolge. */
export function mentionedHandles(markdown: string): string[] {
  const handles = new Set<string>();
  for (const node of mentionTextNodes(parseMarkdown(markdown))) {
    for (const mention of mentionsInText(node.value ?? "")) handles.add(mention.handle);
  }
  return [...handles];
}

/** Eine angefangene Erwähnung: `start` ist die Position des `@`, `prefix` der Text danach bis zum Cursor. */
export type MentionTrigger = { start: number; prefix: string };

/** Ein `@` am Wortanfang (wie `mentionsInText`), dahinter Buchstaben, Ziffern und Bindestriche bis zum Cursor. */
const TRIGGER = /(?<![\p{L}\p{N}_.@-])@([a-z0-9-]*)$/iu;

/**
 * Steht der Cursor (`caret`) in einer angefangenen Erwähnung? Dann sagt das Ergebnis, wo sie beginnt und was schon
 * getippt ist; auch ein einzelnes `@` zählt. Wie bei fertigen Erwähnungen nicht in Code, Links und Adressen: Das `@`
 * muss in einem Textknoten stehen, der Erwähnungen trägt (der ganze Text zählt, auch ein schließender Backtick hinter
 * dem Cursor). Sonst `null`.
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
