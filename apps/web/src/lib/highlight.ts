// Syntax-Hervorhebung mit Shiki (MIT) für den Text-Viewer. Zieht Shiki, die Grammatiken und die Themes nach:
// nur aus dem Chunk des Viewers importieren, nie aus dem Haupt-Bundle.
import type { CSSProperties } from "react";
import type { GrammarState, HighlighterCore, ThemedToken } from "shiki/core";
import type { TextLanguage } from "@/lib/text-source";

export type Highlightable = Exclude<TextLanguage, "plaintext">;

/** Ein Stück Zeile in einer Farbe; ohne `style` gilt die Textfarbe. */
export type Token = { text: string; style?: CSSProperties };
export type TokenLine = readonly Token[];

type Grammar = Parameters<HighlighterCore["loadLanguage"]>[0];

/**
 * Jede Grammatik ein eigener Import und damit ein eigener Chunk, der erst lädt, wenn eine Datei dieser Sprache
 * erscheint; der Build enthält nur diese und nicht die rund 250 Sprachen von Shiki. `gdresource` kennt Godots
 * `.tscn` und `.tres`.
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
 * So lange dauert ein Abschnitt, in dem mehrere Blöcke am Stück eingefärbt werden, bevor die Oberfläche wieder zum Zug
 * kommt (Ziel, keine Garantie: ein angefangener Block läuft zu Ende). Gemessen wird die Zeit, nicht die Zahl der Zeilen:
 * Was eine Zeile kostet, hängt von ihrer Länge ab (bei YAML wächst es mit dem Quadrat) und vom Gerät.
 */
const SLICE_MS = 8;
/**
 * Ein Block, den Shiki am Stück auswertet, hat höchstens so viele Zeilen und Zeichen (mindestens eine Zeile). Kurze
 * Zeilen kosten fast nichts, lange viel; die Zeichengrenze hält auch den teuersten Block bei wenigen Millisekunden.
 */
export const BATCH_LINES = 50;
export const BATCH_CHARS = 2000;
/** Ergebnisse gehen höchstens so oft an die Oberfläche; jedes Mal baut sie die Zeilen neu auf. */
const FLUSH_MS = 100;
/** So lange tokenisieren wir insgesamt höchstens; was dann noch fehlt, bleibt ohne Farbe. */
const BUDGET_MS = 4000;
/**
 * Diese Zeilen und längere bekommen keine Farbe (z. B. minifiziertes JSON in einer Zeile): Die Auswertung wächst
 * mit der Länge schneller als linear, etwa bei YAML 3,5 ms für 1 000 Zeichen, 13 ms für 2 000 und 78 ms für 5 000.
 */
export const MAX_LINE_LENGTH = 1000;
/** Zeit für eine einzelne Zeile, bevor Shiki sie unfarbig lässt (schützt vor Regex-Fallen in Grammatiken). */
const LINE_TIME_LIMIT_MS = 50;

let highlighter: Promise<HighlighterCore> | undefined;

/**
 * Der Highlighter mit der JavaScript-Regex-Engine (kein WebAssembly: rund 450 KB kleiner, keine CSP-Ausnahme) und
 * einem hellen und einem dunklen Theme. Beide Themes färben jeden Token mit CSS-Variablen; welches gilt, entscheidet
 * das Farbschema der Seite, ohne dass neu eingefärbt wird.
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
    // Ein fehlgeschlagener Chunk-Abruf soll beim nächsten Öffnen neu versucht werden.
    created.catch(() => {
      if (highlighter === created) highlighter = undefined;
    });
  }
  return highlighter;
}

const styles = new Map<string, CSSProperties>();

/** `font-style` → `fontStyle`: Reacts Style-Objekte kennen die Schreibweise mit Bindestrich nur für `--var`. */
const camelCase = (name: string) =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** Der Stil eines Tokens; gleiche Stile teilen sich ein Objekt (bei 100 000 Tokens sind es nur wenige Farben). */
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

/** Zeile aus Shikis Tokens; benachbarte Tokens gleichen Stils werden eins, das spart Elemente. */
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

/** Wie viele Zeilen ab `start` in den nächsten Block gehören: höchstens `BATCH_LINES` und `BATCH_CHARS`, mindestens eine. */
function batchEnd(lines: readonly string[], start: number): number {
  let end = start;
  let chars = 0;
  while (end < lines.length && end - start < BATCH_LINES) {
    // Zeilen über der Grenze wertet Shiki nicht aus; sie kosten nichts.
    const length = lines[end]?.length ?? 0;
    const cost = length >= MAX_LINE_LENGTH ? 0 : length;
    if (end > start && chars + cost > BATCH_CHARS) break;
    chars += cost;
    end++;
  }
  return end;
}

/**
 * Färbt `lines` in `language` ein und meldet das Ergebnis stückweise (`onChunk`, in Zeilenreihenfolge). Die Arbeit
 * läuft in Abschnitten von wenigen Millisekunden (je mehrere Blöcke von Zeilen, die Shiki am Stück auswertet), zwischen
 * denen die Oberfläche zum Zug kommt: Die Seite bleibt bedienbar, auch bei Dateien mit sehr langen Zeilen. Die Grammatik
 * läuft über Blöcke und Abschnitte hinweg weiter (mehrzeilige Kommentare, YAML-Blöcke), das Ergebnis ist dasselbe wie in
 * einem Zug. `signal` bricht ab. Lädt eine Grammatik nicht, wirft der Aufruf; die Zeilen bleiben dann ohne Farbe.
 */
export async function highlightLines(
  lines: readonly string[],
  language: Highlightable,
  onChunk: (tokens: TokenLine[]) => void,
  signal: AbortSignal,
): Promise<void> {
  const shiki = await getHighlighter();
  if (!shiki.getLoadedLanguages().includes(language))
    await shiki.loadLanguage(GRAMMARS[language]());

  let state: GrammarState | undefined;
  let pending: TokenLine[] = [];
  let lastFlush = Number.NEGATIVE_INFINITY; // das erste Ergebnis geht sofort hinaus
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
        lang: language,
        themes: { light: "github-light", dark: "github-dark" },
        defaultColor: false,
        grammarState: state,
        tokenizeMaxLineLength: MAX_LINE_LENGTH,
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
  // Abgebrochen wird nichts mehr gemeldet; ist das Zeitbudget aufgebraucht, geht der Rest hinaus.
  if (!signal.aborted) flush();
}
