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

// react-markdown with remark-gfm sits behind this import: only Markdown files load the chunk.
const MarkdownView = lazy(() => import("@/components/asset-detail/markdown-view"));

/** Prose wraps, source code does not: in source the line matters, in prose the reading. */
const WRAPPED_BY_DEFAULT: readonly TextLanguage[] = ["plaintext", "markdown"];

const NO_TOKENS: readonly TokenLine[] = [];

/**
 * The colours of the lines of `lines` once they are ready (top ones first). Until then, and when `enabled` is off or
 * highlighting fails (chunk not loadable), the text stays readable without colour.
 */
function useTokens(lines: string[], language: TextLanguage, enabled: boolean) {
  // The lines are part of the result: after a switch (different text, source instead of Markdown) old colours never land on the wrong lines.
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

/** Why a line is highlighted: selected (selection), location of a comment in progress (draft) or lines of a thread. */
type Tint = "selection" | "draft" | "thread";
const TINT: Record<Tint, string> = {
  selection: "bg-signal/20",
  draft: "bg-signal/15",
  thread: "bg-signal/10",
};

/**
 * The markers of threads starting at this line, in the line gutter left of the number. Several sit side by side towards
 * the left. The gutter does not take keys and pointer from the text: `indent-0`, because the line indents its text.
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
 * One line; if neither text nor colour changes, it stays untouched while the others are re-coloured. The line ending is
 * part of the text: without it, empty lines would be lost when selecting and copying (empty blocks produce no line
 * break). The number is an empty element (`.line-no`, the counter is in CSS): a click on it selects the line for a
 * comment. `marks` are the thread markers, `tint` the highlight.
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
              // biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity; their position in the line is their key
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
  /** Comments on lines (F-53): the page and its threads, otherwise `null`. */
  pins: PinsApi | null;
  /** Are there line comments? Then the gutter shows markers. */
  marked: boolean;
  /** Can lines be selected for a comment (the role allows it)? Then the numbers are clickable. */
  commentable: boolean;
  selection?: LineSelection;
  onSelectLine: (line: number, extend: boolean) => void;
};

const within = (range: { from: number; to: number } | undefined, line: number) =>
  !!range && line >= range.from && line <= range.to;

/** Lines with numbers and colours; scrolls on its own and takes the arrow keys when focused. */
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

  // Markers by their first line; each line always gets the same list as long as the threads do not change.
  const marks = useMemo(() => {
    const byLine = new Map<number, Pin[]>();
    for (const pin of marked ? (pins?.pins ?? []) : []) {
      if (pin.anchor.kind === "lines") {
        byLine.set(pin.anchor.from, [...(byLine.get(pin.anchor.from) ?? []), pin]);
      }
    }
    return byLine;
  }, [pins?.pins, marked]);
  // Highlighted: the selected lines, the location of the comment in progress, the lines of the selected or hovered thread.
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

  // A click on a line number (Shift: range); the line knows its own number.
  const numberAt = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    return target.classList.contains("line-no")
      ? Number(target.parentElement?.dataset.line)
      : undefined;
  };

  return (
    <section
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling area must be able to take focus so the keyboard can scroll it
      tabIndex={0}
      aria-label={t("viewer.text.content", { name })}
      className={cn(
        STAGE_MAX_SIZE,
        "overflow-auto rounded-xl border bg-secondary/40 outline-none focus-visible:ring-3 focus-visible:ring-ring",
      )}
    >
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the mouse path to the lines; with the keyboard you select them in the bar above the text */}
      <pre
        className={cn(
          "code-lines font-mono text-[13px] leading-5",
          // With line markers the gutter gets room for them on the left.
          marked ? "py-3 pr-3 pl-10" : "p-3",
          wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full whitespace-pre",
        )}
        style={{ "--digits": digits } as CSSProperties}
        data-commentable={commentable || undefined}
        // Shift-click on a number selects a range without selecting the text next to it.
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
              // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity; their number is their position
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

/** Copies the text to the clipboard and also reports the result to screen readers. */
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
  /** The start of the file: at most `TEXT_LIMIT` bytes. */
  text: string;
  /** The file is longer than `text`. */
  truncated: boolean;
};

/**
 * Text viewer (F-32): toolbar with wrapping and copying (for Markdown also switching between rendered view and source),
 * with the text below, with line numbers and highlighting. If the file is larger than the loaded start or the line
 * limit, a hint with a download sits above it.
 */
export default function TextDisplay({ asset, version, file, text, truncated }: TextDisplayProps) {
  const { t, i18n } = useTranslation();
  const assetSource = useAssetSource(asset, version);
  const language = languageOf(file);
  const prepared = useMemo(() => prepareText(text, language), [text, language]);
  const [source, setSource] = useState(false);
  const [wrap, setWrap] = useState(WRAPPED_BY_DEFAULT.includes(language));
  // The lines selected for a comment (F-53), before they become a location (`pins.draft`).
  const [selection, setSelection] = useState<LineSelection>();
  const pins = usePins();
  const locale = i18n.resolvedLanguage;

  const markdown = language === "markdown";
  // Very large Markdown would freeze the page while rendering: then source only.
  const renderable = markdown && text.length <= MARKDOWN_MAX_CHARS;
  const rendered = renderable && !source;
  const highlight = language !== "plaintext" && prepared.text.length <= HIGHLIGHT_MAX_CHARS;
  const number = new Intl.NumberFormat(locale);

  // Rendered Markdown is never truncated: it is shorter than `TEXT_LIMIT` and has fewer lines than the limit.
  const notice = prepared.more
    ? t("viewer.text.truncatedLines", { lines: number.format(prepared.lines.length) })
    : truncated
      ? t("viewer.text.truncatedBytes", {
          shown: formatBytes(TEXT_LIMIT, locale),
          size: formatBytes(file.size, locale),
        })
      : undefined;
  // Line comments apply to the source view and only when the shown lines are those of the file: single-line JSON gets
  // indented, and then its numbers are not those of the file an agent refers to. The server accepts a `lines` anchor
  // only for text files (by MIME type and extension); an asset someone set to "Text" although the file is something
  // else would get 422 `anchor_invalid`.
  const reindented = prepared.text !== text;
  const marked =
    !!pins && !rendered && !reindented && deriveAssetType(file.mime, file.path) === "text";
  // Whoever may comment may select lines; every role sees the markers.
  const commentable = marked && !!pins?.canPlace;
  // What does not work for this file is shown next to the buttons, so nobody has to look for the cause.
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
    // `minmax(0, 1fr)`: a long line or code block does not widen the column beyond the page (on phones); it scrolls inside.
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
              // The path for keyboard and touch: the lines can be typed into the bar.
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
