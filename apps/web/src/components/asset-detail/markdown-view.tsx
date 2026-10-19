import { ImageOffIcon } from "lucide-react";
import { type ComponentProps, memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkMentions } from "@/lib/markdown-mentions";
import { safeUrl } from "@/lib/safe-url";

const LINK_REL = "noopener noreferrer nofollow";

/**
 * Link aus dem Markdown: nur `http(s)` und `mailto`, in einem neuen Tab ohne Referrer. Was `safeUrl` ablehnt
 * (`javascript:`, relative Adressen), bleibt Text ohne Link.
 */
function MarkdownLink({ href, children }: ComponentProps<"a">) {
  const url = href ? safeUrl(href) : undefined;
  if (!url) return <span>{children}</span>;
  const mail = url.startsWith("mailto:");
  return (
    <a href={url} target={mail ? undefined : "_blank"} rel={LINK_REL} referrerPolicy="no-referrer">
      {children}
    </a>
  );
}

/**
 * Bilder lädt der Viewer nie von selbst: weder von fremden Hosts (kein Tracking-Pixel in Nutzer-Markdown, N-5)
 * noch sonst. Es erscheint der Alternativtext, bei einer Web-Adresse als Link, den man bewusst anklicken kann.
 */
function MarkdownImage({ src, alt }: ComponentProps<"img">) {
  const { t } = useTranslation();
  const url = typeof src === "string" ? safeUrl(src) : undefined;
  const content = (
    <>
      <ImageOffIcon aria-hidden className="mr-1 inline size-4 align-text-bottom" />
      {alt || t("viewer.text.imageBlocked")}
    </>
  );
  if (!url || url.startsWith("mailto:"))
    return <span className="text-muted-foreground">{content}</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel={LINK_REL}
      referrerPolicy="no-referrer"
      title={t("viewer.text.imageExternal", { url })}
    >
      {content}
    </a>
  );
}

const COMPONENTS: Components = { a: MarkdownLink, img: MarkdownImage };
const REMARK_PLUGINS = [remarkGfm];
type RemarkPlugins = NonNullable<Options["remarkPlugins"]>;

/** Überschriften in einem Kommentar gliedern die Seite nicht: Sie erscheinen fett im Fließtext. */
function CompactHeading({ children }: ComponentProps<"h1">) {
  return <p className="font-semibold">{children}</p>;
}
const COMPACT_COMPONENTS: Components = {
  ...COMPONENTS,
  h1: CompactHeading,
  h2: CompactHeading,
  h3: CompactHeading,
  h4: CompactHeading,
  h5: CompactHeading,
  h6: CompactHeading,
};

/**
 * Markdown gerendert, aber nie als HTML des Nutzers: Rohes HTML im Text (`<script>`, `<img onerror=…>`) erscheint
 * als Text, weil `rehype-raw` fehlt und nirgends HTML-Text in die Seite gesetzt wird; Elemente baut allein React aus
 * dem Syntaxbaum. Dazu Links und Bilder wie in `MarkdownLink` und `MarkdownImage`. Mit GFM (Tabellen,
 * Aufgabenlisten, Durchgestrichenes), wie Agenten es schreiben. Eigener Chunk, den nur Markdown-Dateien laden.
 *
 * Mit `compact` die schlichte Variante für Kommentare: ohne Karte, Überschriften als fetter Text, und
 * `@handle` ist hervorgehoben (als Text, kein Link). `mentions` nennt die Handles, die der Server als Erwähnung
 * erkannt hat; nur diese werden hervorgehoben, ohne Angabe jede Schreibweise (Vorschau vor dem Speichern).
 */
function MarkdownView({
  text,
  compact = false,
  mentions,
}: {
  text: string;
  compact?: boolean;
  mentions?: readonly string[];
}) {
  const plugins = useMemo<RemarkPlugins>(
    () => (compact ? [remarkGfm, [remarkMentions, mentions]] : REMARK_PLUGINS),
    [compact, mentions],
  );
  return (
    <div
      className={
        compact
          ? "markdown markdown-compact text-sm"
          : "markdown rounded-xl border bg-card p-4 text-card-foreground text-sm sm:p-6"
      }
    >
      <Markdown remarkPlugins={plugins} components={compact ? COMPACT_COMPONENTS : COMPONENTS}>
        {text}
      </Markdown>
    </div>
  );
}

// Nur neu rendern, wenn sich der Text ändert: Das Parsen großer Dokumente kostet.
export default memo(MarkdownView);
