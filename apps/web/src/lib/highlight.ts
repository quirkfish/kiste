// Syntax highlighting with Shiki (MIT) for the text viewer. Pulls in Shiki, the grammars and the themes: import only from
// the viewer's chunk, never from the main bundle.
import type { CSSProperties } from "react";
import type { GrammarState, HighlighterCore, ThemedToken } from "shiki/core";
import type { TextLanguage } from "@/lib/text-source";

export type Highlightable = Exclude<TextLanguage, "plaintext">;

/** A piece of a line in one colour; without `style` the text colour applies. */
export type Token = { text: string; style?: CSSProperties };
export type TokenLine = readonly Token[];

type Grammar = Parameters<HighlighterCore["loadLanguage"]>[0];

/**
 * Each grammar is its own import and thus its own chunk, loaded only when a file in that language appears; the build
 * contains only these and not Shiki's roughly 250 languages. `gdresource` knows Godot's `.tscn` and `.tres`.
 */
const GRAMMARS: Record<Highlightable, () => Grammar> = {
  markdown: () => import("shiki/langs/markdown.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  gdresource: () => import("shiki/langs/gdresource.mjs"),
  gdscript: () => import("shiki/langs/gdscript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  csv: () => import("shiki/langs/csv.mjs"),
};

/**
 * How long a slice lasts in which several blocks are highlighted in one go before the UI gets its turn again (a target,
 * not a guarantee: a block that has started runs to completion). Time is measured, not the number of lines: what a line
 * costs depends on its length (with YAML it grows quadratically) and on the device.
 */
const SLICE_MS = 8;
/**
 * A block Shiki tokenizes in one go has at most this many lines and characters (at least one line). Short lines cost
 * almost nothing, long ones a lot; the character limit keeps even the most expensive block at a few milliseconds.
 */
export const BATCH_LINES = 50;
export const BATCH_CHARS = 2000;
/** Results go to the UI at most this often; each time it rebuilds the lines. */
const FLUSH_MS = 100;
/** The total time we spend tokenizing at most; whatever is still missing then stays uncoloured. */
const BUDGET_MS = 4000;
/**
 * Lines of this length and longer get no colour (e.g. minified JSON on one line): tokenizing grows faster than linearly
 * with length, e.g. for YAML 3.5 ms for 1,000 characters, 13 ms for 2,000 and 78 ms for 5,000.
 */
export const MAX_LINE_LENGTH = 1000;
/** Time for a single line before Shiki leaves it uncoloured (protects against regex traps in grammars). */
const LINE_TIME_LIMIT_MS = 50;
/** The same for the warm-up line, which also compiles the grammar's patterns: 20 ms on a fast PC, more on slow devices. */
const WARM_UP_TIME_LIMIT_MS = 500;

const OPTIONS = {
  themes: { light: "github-light", dark: "github-dark" },
  defaultColor: false,
  tokenizeMaxLineLength: MAX_LINE_LENGTH,
} as const;

let highlighter: Promise<HighlighterCore> | undefined;

/**
 * The highlighter with the JavaScript regex engine (no WebAssembly: about 450 KB smaller, no CSP exception) and a light
 * and a dark theme. Both themes colour every token with CSS variables; the page's colour scheme decides which applies,
 * without re-highlighting.
 */
function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighter) {
    const created = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
      ]);
      return createHighlighterCore({
        themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })();
    highlighter = created;
    // A failed chunk fetch should be retried the next time it opens.
    created.catch(() => {
      if (highlighter === created) highlighter = undefined;
    });
  }
  return highlighter;
}

const styles = new Map<string, CSSProperties>();

/** `font-style` → `fontStyle`: React's style objects only accept the hyphenated spelling for `--var`. */
const camelCase = (name: string) =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** A token's style; equal styles share one object (with 100,000 tokens there are only a few colours). */
function styleOf(htmlStyle: Record<string, string> | undefined): CSSProperties | undefined {
  if (!htmlStyle) return undefined;
  const entries = Object.entries(htmlStyle);
  if (entries.length === 0) return undefined;
  const key = entries.map(([name, value]) => `${name}:${value}`).join(";");
  let style = styles.get(key);
  if (!style) {
    style = Object.fromEntries(
      entries.map(([name, value]) => [name.startsWith("--") ? name : camelCase(name), value]),
    ) as CSSProperties;
    styles.set(key, style);
  }
  return style;
}

/** A line from Shiki's tokens; adjacent tokens of the same style are merged, which saves elements. */
function toLine(line: ThemedToken[]): TokenLine {
  const tokens: Token[] = [];
  for (const { content, htmlStyle } of line) {
    const style = styleOf(htmlStyle);
    const last = tokens.at(-1);
    if (last && last.style === style) last.text += content;
    else tokens.push({ text: content, style });
  }
  return tokens;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));

/** How many lines from `start` belong in the next block: at most `BATCH_LINES` and `BATCH_CHARS`, at least one. */
function batchEnd(lines: readonly string[], start: number): number {
  let end = start;
  let chars = 0;
  while (end < lines.length && end - start < BATCH_LINES) {
    // Shiki does not tokenize lines over the limit; they cost nothing.
    const length = lines[end]?.length ?? 0;
    const cost = length >= MAX_LINE_LENGTH ? 0 : length;
    if (end > start && chars + cost > BATCH_CHARS) break;
    chars += cost;
    end++;
  }
  return end;
}

/**
 * Highlights `lines` in `language` and reports the result piece by piece (`onChunk`, in line order). The work runs in
 * slices of a few milliseconds (each several blocks of lines Shiki tokenizes in one go), between which the UI gets its
 * turn: the page stays responsive, even for files with very long lines. The grammar state carries across blocks and
 * slices (multi-line comments, YAML blocks), so the result is the same as in one go. `signal` aborts. If a grammar fails
 * to load, the call throws; the lines then stay uncoloured.
 */
export async function highlightLines(
  lines: readonly string[],
  language: Highlightable,
  onChunk: (tokens: TokenLine[]) => void,
  signal: AbortSignal,
): Promise<void> {
  const shiki = await getHighlighter();
  if (!shiki.getLoadedLanguages().includes(language)) {
    await shiki.loadLanguage(GRAMMARS[language]());
    // Shiki compiles a grammar's patterns when a line first needs them. That time counts towards the line's limit, and
    // on a slow device the first line would lose its colours halfway. So one line runs ahead; its result is not used.
    shiki.codeToTokens(lines.find((line) => line !== "") ?? "", {
      ...OPTIONS,
      lang: language,
      tokenizeTimeLimit: WARM_UP_TIME_LIMIT_MS,
    });
  }

  let state: GrammarState | undefined;
  let pending: TokenLine[] = [];
  let lastFlush = Number.NEGATIVE_INFINITY; // the first result goes out right away
  const flush = () => {
    if (pending.length > 0) onChunk(pending);
    pending = [];
    lastFlush = performance.now();
  };

  let start = 0;
  let spent = 0;
  while (start < lines.length && !signal.aborted && spent < BUDGET_MS) {
    const from = performance.now();
    do {
      const end = batchEnd(lines, start);
      const result = shiki.codeToTokens(lines.slice(start, end).join("\n"), {
        ...OPTIONS,
        lang: language,
        grammarState: state,
        tokenizeTimeLimit: LINE_TIME_LIMIT_MS,
      });
      state = result.grammarState;
      for (const line of result.tokens) pending.push(toLine(line));
      start = end;
    } while (start < lines.length && performance.now() - from < SLICE_MS);
    spent += performance.now() - from;
    if (start >= lines.length || performance.now() - lastFlush >= FLUSH_MS) flush();
    await nextTask();
  }
  // Once aborted nothing is reported; if the time budget is used up, the rest goes out.
  if (!signal.aborted) flush();
}
