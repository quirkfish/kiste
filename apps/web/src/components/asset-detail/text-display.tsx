import type { VersionFile } from "@kiste/api";
import { cn } from "cn";
import { CheckIcon, CodeIcon, CopyIcon, DownloadIcon, WrapTextIcon } from "lucide-react";
import {
  type CSSProperties,
  lazy,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { fileUrl } from "@/api";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_MAX_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { copyText } from "@/lib/clipboard";
import { formatBytes } from "@/lib/format";
import { highlightLines, type TokenLine } from "@/lib/highlight";
import { HIGHLIGHT_MAX_CHARS, MARKDOWN_MAX_CHARS, prepareText } from "@/lib/text-lines";
import { languageOf, TEXT_LIMIT, type TextLanguage } from "@/lib/text-source";

// react-markdown mit remark-gfm steckt erst hinter diesem Import: Nur Markdown-Dateien laden den Chunk.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/** Fließtext bricht um, Quelltext nicht: Beim Quelltext zählt die Zeile, beim Fließtext das Lesen. */
const WRAPPED_BY_DEFAULT: readonly TextLanguage[] = ["plaintext", "markdown"];

const NO_TOKENS: readonly TokenLine[] = [];

/**
 * Die Farben der Zeilen von `lines`, sobald sie fertig sind (zuerst die oberen). Bis dahin und wenn `enabled`
 * fehlt oder das Einfärben scheitert (Chunk nicht ladbar), bleibt der Text ohne Farbe lesbar.
 */
function useTokens(lines: string[], language: TextLanguage, enabled: boolean) {
  // Die Zeilen gehören zum Ergebnis: Nach einem Wechsel (anderer Text, Quelltext statt Markdown) stehen alte Farben nie an falschen Zeilen.
  const [state, setState] = useState<{ lines: string[]; tokens: readonly TokenLine[] }>({
    lines,
    tokens: NO_TOKENS,
  });
  useEffect(() => {
    if (!enabled || language === "plaintext") return;
    const controller = new AbortController();
    highlightLines(
      lines,
      language,
      (chunk) =>
        setState((prev) => ({
          lines,
          tokens: prev.lines === lines ? prev.tokens.concat(chunk) : chunk,
        })),
      controller.signal,
    ).catch((error) => {
      if (!controller.signal.aborted) console.warn("Syntax highlighting failed", error);
    });
    return () => controller.abort();
  }, [lines, language, enabled]);
  return state.lines === lines ? state.tokens : NO_TOKENS;
}

/**
 * Eine Zeile; ändert sich weder Text noch Farbe, bleibt sie beim Nachfärben der anderen unberührt. Das Zeilenende
 * steht im Text: Ohne es fielen Leerzeilen beim Markieren und Kopieren weg (leere Blöcke ergeben keinen Umbruch).
 */
const Line = memo(function Line({ text, tokens }: { text: string; tokens?: TokenLine }) {
  return (
    <span className="code-line">
      {tokens
        ? tokens.map((token, i) =>
            token.style ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: Token haben keine Identität; ihre Stelle in der Zeile ist ihre Kennung
              <span key={i} className="code-token" style={token.style}>
                {token.text}
              </span>
            ) : (
              token.text
            ),
          )
        : text}
      {"\n"}
    </span>
  );
});

type CodeViewProps = {
  name: string;
  lines: string[];
  language: TextLanguage;
  highlight: boolean;
  wrap: boolean;
};

/** Zeilen mit Nummern und Farben; scrollt für sich und nimmt mit Fokus die Pfeiltasten an. */
function CodeView({ name, lines, language, highlight, wrap }: CodeViewProps) {
  const { t } = useTranslation();
  const tokens = useTokens(lines, language, highlight);
  const digits = String(lines.length).length;

  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Ein scrollender Bereich muss den Fokus nehmen können, damit die Tastatur ihn bewegt
      tabIndex={0}
      aria-label={t("viewer.text.content", { name })}
      className={cn(
        STAGE_MAX_SIZE,
        "overflow-auto rounded-xl border bg-muted/40 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      <pre
        className={cn(
          "code-lines p-3 font-mono text-[13px] leading-5",
          wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full whitespace-pre",
        )}
        style={{ "--digits": digits } as CSSProperties}
      >
        <code>
          {lines.map((text, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Zeilen haben keine Identität; ihre Nummer ist ihre Stelle
            <Line key={i} text={text} tokens={tokens[i]} />
          ))}
        </code>
      </pre>
    </section>
  );
}

type CopyState = "idle" | "copied" | "failed";

/** Kopiert den Text in die Zwischenablage und meldet das Ergebnis auch Screenreadern. */
function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    setState((await copyText(text)) ? "copied" : "failed");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 2000);
  }

  return (
    <>
      <ToolButton label={t(`viewer.text.copy.${state}`)} onClick={copy}>
        {state === "copied" ? <CheckIcon /> : <CopyIcon />}
      </ToolButton>
      <span role="status" className="sr-only">
        {state === "idle" ? "" : t(`viewer.text.copy.${state}`)}
      </span>
    </>
  );
}

export type TextDisplayProps = ViewerProps & {
  file: VersionFile;
  /** Der Anfang der Datei: höchstens `TEXT_LIMIT` Bytes. */
  text: string;
  /** Die Datei ist länger als `text`. */
  truncated: boolean;
};

/**
 * Text-Viewer (F-32): Werkzeugleiste mit Umbruch und Kopieren (bei Markdown dazu der Wechsel zwischen
 * gerenderter Ansicht und Quelltext), darunter der Text mit Zeilennummern und Hervorhebung. Ist die Datei größer als
 * der geladene Anfang oder die Zeilengrenze, steht ein Hinweis mit Download darüber.
 */
export default function TextDisplay({ asset, version, file, text, truncated }: TextDisplayProps) {
  const { t, i18n } = useTranslation();
  const language = languageOf(file);
  const prepared = useMemo(() => prepareText(text, language), [text, language]);
  const [source, setSource] = useState(false);
  const [wrap, setWrap] = useState(WRAPPED_BY_DEFAULT.includes(language));
  const locale = i18n.resolvedLanguage;

  const markdown = language === "markdown";
  // Sehr großes Markdown würde beim Rendern die Seite anhalten: dann nur der Quelltext.
  const renderable = markdown && text.length <= MARKDOWN_MAX_CHARS;
  const rendered = renderable && !source;
  const highlight = language !== "plaintext" && prepared.text.length <= HIGHLIGHT_MAX_CHARS;
  const number = new Intl.NumberFormat(locale);

  // Gerendertes Markdown ist nie abgeschnitten: Es ist kürzer als `TEXT_LIMIT` und hat weniger Zeilen als die Grenze.
  const notice = prepared.more
    ? t("viewer.text.truncatedLines", { lines: number.format(prepared.lines.length) })
    : truncated
      ? t("viewer.text.truncatedBytes", {
          shown: formatBytes(TEXT_LIMIT, locale),
          size: formatBytes(file.size, locale),
        })
      : undefined;
  // Was bei dieser Datei nicht geht, steht neben den Knöpfen, damit niemand die Ursache sucht.
  const limits = [
    markdown && !renderable && t("viewer.text.renderOff"),
    !rendered && language !== "plaintext" && !highlight && t("viewer.text.highlightOff"),
  ].filter(Boolean);

  return (
    <section aria-label={t("viewer.text.label")} className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <div className="flex items-center gap-1">
          {markdown && (
            <ToolButton
              label={t("viewer.text.source")}
              pressed={source || !renderable}
              disabled={!renderable}
              onClick={() => setSource((on) => !on)}
            >
              <CodeIcon />
            </ToolButton>
          )}
          <ToolButton
            label={t("viewer.text.wrap")}
            pressed={wrap && !rendered}
            disabled={rendered}
            onClick={() => setWrap((on) => !on)}
          >
            <WrapTextIcon />
          </ToolButton>
          <CopyButton text={prepared.text} />
        </div>
        {limits.length > 0 && <span className="text-muted-foreground">{limits.join(" ")}</span>}
        {!rendered && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {t("viewer.text.lines", {
              count: prepared.lines.length,
              value: number.format(prepared.lines.length),
            })}
          </span>
        )}
      </div>

      {notice && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <p>{notice}</p>
          <Button asChild variant="outline" size="sm">
            <a href={fileUrl(asset.id, version.number, file.path)} download>
              <DownloadIcon />
              {t("assetDetail.download")}
            </a>
          </Button>
        </div>
      )}

      {prepared.lines.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm">
          {t("viewer.text.empty")}
        </p>
      ) : rendered ? (
        <Suspense fallback={<Skeleton className="h-48 w-full" />}>
          <MarkdownView text={text} />
        </Suspense>
      ) : (
        <CodeView
          name={file.path}
          lines={prepared.lines}
          language={language}
          highlight={highlight}
          wrap={wrap}
        />
      )}
    </section>
  );
}
