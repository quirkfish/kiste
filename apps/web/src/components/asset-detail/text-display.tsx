import { deriveAssetType } from "@kiste/core";
import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  MessageSquareTextIcon,
  WrapTextIcon,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  type MouseEvent,
  memo,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import { LineSelectionBar } from "@/components/asset-detail/line-selection-bar";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import { STAGE_MAX_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import { type PinsApi, usePins } from "@/components/pins/pins-provider";
import { ThreadMarker } from "@/components/pins/thread-marker";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { SourceFile } from "@/lib/asset-source";
import { copyText } from "@/lib/clipboard";
import { formatBytes } from "@/lib/format";
import { highlightLines, type TokenLine } from "@/lib/highlight";
import { lineSpan, type Pin } from "@/lib/pins";
import {
  HIGHLIGHT_MAX_CHARS,
  type LineSelection,
  linesAnchor,
  MARKDOWN_MAX_CHARS,
  prepareText,
  selectLine,
} from "@/lib/text-lines";
import { languageOf, TEXT_LIMIT, type TextLanguage } from "@/lib/text-source";
import { cn } from "@/lib/utils";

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

/** Wodurch eine Zeile hervorgehoben ist: gewählt (Auswahl), Ort eines Kommentars in Arbeit (Entwurf) oder Zeilen eines Threads. */
type Tint = "selection" | "draft" | "thread";
const TINT: Record<Tint, string> = {
  selection: "bg-signal/20",
  draft: "bg-signal/15",
  thread: "bg-signal/10",
};

/**
 * Die Marker der Threads, die an dieser Zeile beginnen, in der Zeilenspalte links der Nummer. Mehrere stehen nebeneinander
 * nach links. Die Spalte nimmt Tasten und Zeiger nicht vom Text: `indent-0`, denn die Zeile rückt ihren Text ein.
 */
function LineMarkers({ marks }: { marks: readonly Pin[] }) {
  return (
    <span className="absolute top-0 right-full flex indent-0 flex-row-reverse gap-0.5 pr-1.5">
      {marks.map((pin) => (
        <ThreadMarker key={pin.thread.root.id} pin={pin} size="sm" />
      ))}
    </span>
  );
}

/**
 * Eine Zeile; ändert sich weder Text noch Farbe, bleibt sie beim Nachfärben der anderen unberührt. Das Zeilenende
 * steht im Text: Ohne es fielen Leerzeilen beim Markieren und Kopieren weg (leere Blöcke ergeben keinen Umbruch).
 * Die Nummer ist ein leeres Element (`.line-no`, der Zähler steht im CSS): Ein Klick darauf wählt die Zeile für einen
 * Kommentar. `marks` sind die Marker der Threads, `tint` die Hervorhebung.
 */
const Line = memo(function Line({
  n,
  text,
  tokens,
  marks,
  tint,
}: {
  n: number;
  text: string;
  tokens?: TokenLine;
  marks?: readonly Pin[];
  tint?: Tint;
}) {
  return (
    <span className={cn("code-line", tint && TINT[tint])} data-line={n} data-tint={tint}>
      <span className="line-no" />
      {marks && <LineMarkers marks={marks} />}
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
  /** Kommentare zu Zeilen (F-53): die Seite und ihre Threads, sonst `null`. */
  pins: PinsApi | null;
  /** Gibt es Zeilenkommentare? Dann zeigt die Zeilenspalte Marker. */
  marked: boolean;
  /** Lassen sich Zeilen für einen Kommentar wählen (die Rolle erlaubt es)? Dann sind die Nummern anklickbar. */
  commentable: boolean;
  selection?: LineSelection;
  onSelectLine: (line: number, extend: boolean) => void;
};

const within = (range: { from: number; to: number } | undefined, line: number) =>
  !!range && line >= range.from && line <= range.to;

/** Zeilen mit Nummern und Farben; scrollt für sich und nimmt mit Fokus die Pfeiltasten an. */
function CodeView({
  name,
  lines,
  language,
  highlight,
  wrap,
  pins,
  marked,
  commentable,
  selection,
  onSelectLine,
}: CodeViewProps) {
  const { t } = useTranslation();
  const tokens = useTokens(lines, language, highlight);
  const digits = String(lines.length).length;

  // Die Marker nach ihrer ersten Zeile; jede Zeile bekommt immer dieselbe Liste, solange sich die Threads nicht ändern.
  const marks = useMemo(() => {
    const byLine = new Map<number, Pin[]>();
    for (const pin of marked ? (pins?.pins ?? []) : []) {
      if (pin.anchor.kind === "lines") {
        byLine.set(pin.anchor.from, [...(byLine.get(pin.anchor.from) ?? []), pin]);
      }
    }
    return byLine;
  }, [pins?.pins, marked]);
  // Hervorgehoben: die gewählten Zeilen, der Ort des Kommentars in Arbeit, die Zeilen des gewählten oder überfahrenen Threads.
  const draft = pins?.draft?.kind === "lines" ? lineSpan(pins.draft) : undefined;
  const threads = [pins?.hovered, pins?.selected?.id].flatMap((id) => {
    const anchor = id ? pins?.pinOf(id)?.anchor : undefined;
    return anchor?.kind === "lines" ? [lineSpan(anchor)] : [];
  });
  const tintOf = (line: number): Tint | undefined =>
    within(selection, line)
      ? "selection"
      : within(draft, line)
        ? "draft"
        : threads.some((range) => within(range, line))
          ? "thread"
          : undefined;

  // Ein Klick auf eine Zeilennummer (Umschalt: Bereich); die Zeile weiß ihre Nummer selbst.
  const numberAt = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    return target.classList.contains("line-no")
      ? Number(target.parentElement?.dataset.line)
      : undefined;
  };

  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Ein scrollender Bereich muss den Fokus nehmen können, damit die Tastatur ihn bewegt
      tabIndex={0}
      aria-label={t("viewer.text.content", { name })}
      className={cn(
        STAGE_MAX_SIZE,
        "overflow-auto rounded-xl border bg-secondary/40 outline-none focus-visible:ring-3 focus-visible:ring-ring",
      )}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: der Weg mit der Maus zu den Zeilen; mit der Tastatur wählt man sie in der Leiste über dem Text */}
      <pre
        className={cn(
          "code-lines font-mono text-[13px] leading-5",
          // Mit Zeilenmarkern bekommt die Zeilenspalte links Platz für sie.
          marked ? "py-3 pr-3 pl-10" : "p-3",
          wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full whitespace-pre",
        )}
        style={{ "--digits": digits } as CSSProperties}
        data-commentable={commentable || undefined}
        // Umschalt-Klick auf eine Nummer wählt einen Bereich, ohne den Text daneben zu markieren.
        onMouseDown={
          commentable
            ? (event) => {
                if (event.shiftKey && numberAt(event)) event.preventDefault();
              }
            : undefined
        }
        onClick={
          commentable
            ? (event) => {
                const line = numberAt(event);
                if (line) onSelectLine(line, event.shiftKey);
              }
            : undefined
        }
      >
        <code>
          {lines.map((text, i) => (
            <Line
              // biome-ignore lint/suspicious/noArrayIndexKey: Zeilen haben keine Identität; ihre Nummer ist ihre Stelle
              key={i}
              n={i + 1}
              text={text}
              tokens={tokens[i]}
              marks={marks.get(i + 1)}
              tint={tintOf(i + 1)}
            />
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
  file: SourceFile;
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
  const assetSource = useAssetSource(asset, version);
  const language = languageOf(file);
  const prepared = useMemo(() => prepareText(text, language), [text, language]);
  const [source, setSource] = useState(false);
  const [wrap, setWrap] = useState(WRAPPED_BY_DEFAULT.includes(language));
  // Die gewählten Zeilen für einen Kommentar (F-53), bevor daraus ein Ort (`pins.draft`) wird.
  const [selection, setSelection] = useState<LineSelection>();
  const pins = usePins();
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
  // Zeilenkommentare gelten für die Quellansicht und nur, wenn die gezeigten Zeilen die der Datei sind: Einzeiliges JSON
  // wird eingerückt, und dann sind ihre Nummern nicht die der Datei, auf die sich ein Agent bezieht. Der Server nimmt
  // einen Anker `lines` nur für Textdateien (nach MIME-Typ und Endung); ein Asset, das jemand auf „Text“ gestellt hat,
  // obwohl die Datei etwas anderes ist, bekäme 422 `anchor_invalid`.
  const reindented = prepared.text !== text;
  const marked =
    !!pins && !rendered && !reindented && deriveAssetType(file.mime, file.path) === "text";
  // Zeilen wählen darf, wer kommentieren darf; die Marker sieht jede Rolle.
  const commentable = marked && !!pins?.canPlace;
  // Was bei dieser Datei nicht geht, steht neben den Knöpfen, damit niemand die Ursache sucht.
  const limits = [
    markdown && !renderable && t("viewer.text.renderOff"),
    !rendered && language !== "plaintext" && !highlight && t("viewer.text.highlightOff"),
    pins && !rendered && reindented && t("viewer.text.pins.reindented"),
  ].filter(Boolean);
  const comment = () => {
    if (!pins || !selection) return;
    pins.place(linesAnchor(prepared.lines, selection));
    setSelection(undefined);
  };

  return (
    // `minmax(0, 1fr)`: Eine lange Zeile oder ein Codeblock weitet die Spalte nicht über die Seite hinaus (am Handy), er scrollt in sich.
    <section
      aria-label={t("viewer.text.label")}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2"
    >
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
          {commentable && (
            <ToolButton
              label={t("viewer.text.pins.comment")}
              pressed={!!selection}
              // Der Weg für Tastatur und Berührung: Die Zeilen lassen sich in der Leiste eintippen.
              onClick={() => setSelection((on) => (on ? undefined : { anchor: 1, from: 1, to: 1 }))}
            >
              <MessageSquareTextIcon />
            </ToolButton>
          )}
        </div>
        {limits.length > 0 && <span className="text-muted-foreground">{limits.join(" ")}</span>}
        {commentable && !selection && (
          <span className="hidden text-muted-foreground sm:inline">
            {t("viewer.text.pins.hint")}
          </span>
        )}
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
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-secondary/40 px-3 py-2 text-sm">
          <p>{notice}</p>
          <Button asChild variant="outline" size="sm">
            <a href={assetSource.fileUrl(file.path)} download>
              <DownloadIcon />
              {t("assetDetail.download")}
            </a>
          </Button>
        </div>
      )}

      {commentable && selection && (
        <LineSelectionBar
          selection={selection}
          lineCount={prepared.lines.length}
          onChange={setSelection}
          onComment={comment}
        />
      )}

      {rendered && pins?.pins.some((pin) => pin.anchor.kind === "lines") && (
        <p className="text-muted-foreground text-sm">{t("viewer.text.pins.renderedHint")}</p>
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
          pins={pins}
          marked={marked}
          commentable={commentable}
          selection={selection}
          onSelectLine={(line, extend) => setSelection((old) => selectLine(old, line, extend))}
        />
      )}
    </section>
  );
}
