import { ImageOffIcon } from "lucide-react";
import { type ComponentProps, createContext, memo, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Markdown, { type Components, type ExtraProps, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { findAnchor, rehypeHeadingIds } from "@/lib/markdown-anchors";
import { remarkMentions } from "@/lib/markdown-mentions";
import { pageAnchor, safeUrl } from "@/lib/safe-url";

const LINK_REL = "noopener noreferrer nofollow";

/** Steht das Element in einem Link? Dann darf es selbst keinen enthalten (`<a>` in `<a>` ist ungültig). */
const InsideLink = createContext(false);

/**
 * Link zu einem Ziel im selben Dokument (`#abschnitt`, Fußnoten und deren Rückverweise): Er scrollt dorthin und setzt
 * den Fokus, ohne die Adresse der Seite zu ändern (sie gehört dem Router, und ein Anker änderte sie). Das Ziel sucht er im
 * Markdown-Dokument des Links (`findAnchor`). `props` trägt `id` und `aria-*` der Fußnoten.
 */
function PageLink({
  anchor,
  href,
  children,
  node: _node,
  ...props
}: ComponentProps<"a"> & ExtraProps & { anchor: string }) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        const root = event.currentTarget.closest(".markdown");
        const target = root && findAnchor(root, anchor);
        if (!(target instanceof HTMLElement)) return;
        // Ohne `tabindex` nähme eine Überschrift oder ein Listeneintrag keinen Fokus: Tastatur und Screenreader blieben am
        // Link. Was sich schon fokussieren lässt (der Verweis, zu dem der Rückverweis einer Fußnote springt), bleibt, wie es
        // ist: `-1` nähme es aus der Tab-Reihenfolge.
        if (target.tabIndex < 0) target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView();
      }}
    >
      <InsideLink.Provider value>{children}</InsideLink.Provider>
    </a>
  );
}

/**
 * Link aus dem Markdown: `http(s)` und `mailto` in einem neuen Tab ohne Referrer, `#…` als Sprung im Dokument
 * (`PageLink`). Was `safeUrl` ablehnt (`javascript:`, relative Adressen), bleibt Text ohne Link.
 */
function MarkdownLink({ href, children, ...props }: ComponentProps<"a"> & ExtraProps) {
  const anchor = href ? pageAnchor(href) : undefined;
  if (anchor !== undefined) {
    return (
      <PageLink {...props} href={href} anchor={anchor}>
        {children}
      </PageLink>
    );
  }
  const url = href ? safeUrl(href) : undefined;
  if (!url) return <span>{children}</span>;
  const mail = url.startsWith("mailto:");
  return (
    <a href={url} target={mail ? undefined : "_blank"} rel={LINK_REL} referrerPolicy="no-referrer">
      <InsideLink.Provider value>{children}</InsideLink.Provider>
    </a>
  );
}

/**
 * Bilder lädt der Viewer nie von selbst: weder von fremden Hosts (kein Tracking-Pixel in Nutzer-Markdown, N-5)
 * noch sonst. Es erscheint der Alternativtext, bei einer Web-Adresse als Link, den man bewusst anklicken kann; in einem
 * Link (`[![Bild](…)](ziel)`) bleibt es Text, denn der Link darum gehört dem Ziel des Autors.
 */
function MarkdownImage({ src, alt }: ComponentProps<"img">) {
  const { t } = useTranslation();
  const inLink = useContext(InsideLink);
  const url = typeof src === "string" ? safeUrl(src) : undefined;
  const content = (
    <>
      <ImageOffIcon aria-hidden className="mr-1 inline size-4 align-text-bottom" />
      {alt || t("viewer.text.imageBlocked")}
    </>
  );
  if (inLink) return <span>{content}</span>;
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
const REHYPE_PLUGINS = [rehypeHeadingIds];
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
 * Aufgabenlisten, Durchgestrichenes, Fußnoten), wie Agenten es schreiben; Überschriften sind Ziele für Links wie
 * `[Setup](#setup)`. Eigener Chunk, den nur Markdown-Dateien laden.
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
  const { t } = useTranslation();
  const plugins = useMemo<RemarkPlugins>(
    () => (compact ? [remarkGfm, [remarkMentions, mentions]] : REMARK_PLUGINS),
    [compact, mentions],
  );
  // Die Beschriftungen der Fußnoten (sonst englisch): Überschrift des Abschnitts und Rückverweis.
  const footnotes = useMemo(
    () => ({
      footnoteLabel: t("viewer.text.footnotes"),
      footnoteBackLabel: (index: number) => t("viewer.text.footnoteBack", { number: index + 1 }),
    }),
    [t],
  );
  return (
    <div
      className={
        compact
          ? "markdown markdown-compact text-sm"
          : "markdown rounded-xl border bg-card p-4 text-card-foreground text-sm sm:p-6"
      }
    >
      <Markdown
        remarkPlugins={plugins}
        rehypePlugins={compact ? undefined : REHYPE_PLUGINS}
        remarkRehypeOptions={footnotes}
        components={compact ? COMPACT_COMPONENTS : COMPONENTS}
      >
        {text}
      </Markdown>
    </div>
  );
}

// Nur neu rendern, wenn sich der Text ändert: Das Parsen großer Dokumente kostet.
export default memo(MarkdownView);
