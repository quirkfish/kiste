import { ImageOffIcon } from "lucide-react";
import { type ComponentProps, createContext, memo, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import Markdown, { type Components, type ExtraProps, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { findAnchor, rehypeHeadingIds } from "@/lib/markdown-anchors";
import { remarkFlattenDeep } from "@/lib/markdown-depth";
import { remarkMentions } from "@/lib/markdown-mentions";
import { pageAnchor, safeUrl } from "@/lib/safe-url";

const LINK_REL = "noopener noreferrer nofollow";

/** Is the element inside a link? Then it must not contain one itself (`<a>` in `<a>` is invalid). */
const InsideLink = createContext(false);

/**
 * Link to a target in the same document (`#section`, footnotes and their back references): it scrolls there and sets
 * focus without changing the page URL (it belongs to the router, and an anchor would change it). It looks for the
 * target in the link's Markdown document (`findAnchor`). `props` carries the footnotes' `id` and `aria-*`.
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
        // Without `tabindex` a heading or list item would not take focus: keyboard and screen reader would stay on the
        // link. Whatever is focusable already (the reference a footnote's back reference jumps to) stays as it is: `-1`
        // would remove it from the tab order.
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
 * Link from Markdown: `http(s)` and `mailto` in a new tab without referrer, `#…` as a jump within the document
 * (`PageLink`). Whatever `safeUrl` rejects (`javascript:`, relative URLs) stays text without a link.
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
 * The viewer never loads images by itself: neither from foreign hosts (no tracking pixel in user Markdown, N-5) nor
 * otherwise. The alt text appears instead, for a web URL as a link to click deliberately; inside a link
 * (`[![image](…)](target)`) it stays text, because the surrounding link belongs to the author's target.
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

type RemarkPlugins = NonNullable<Options["remarkPlugins"]>;

const COMPONENTS: Components = { a: MarkdownLink, img: MarkdownImage };
// The depth limit (#28) holds for Markdown files too: a file is user content like a comment.
const REMARK_PLUGINS: RemarkPlugins = [remarkGfm, remarkFlattenDeep];
const REHYPE_PLUGINS = [rehypeHeadingIds];

/** Headings in a comment do not structure the page: they appear bold in the running text. */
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
 * Markdown rendered, but never as user HTML: raw HTML in the text (`<script>`, `<img onerror=…>`) appears as text,
 * because `rehype-raw` is absent and no HTML text is ever set into the page; React alone builds elements from the
 * syntax tree. Links and images as in `MarkdownLink` and `MarkdownImage`. With GFM (tables, task lists, strikethrough,
 * footnotes), as agents write it; headings are link targets like `[Setup](#setup)`. Nesting deeper than
 * `MAX_MARKDOWN_DEPTH` is shown flat (#28). Own chunk, loaded only by Markdown files.
 *
 * With `compact` the plain variant for comments: no card, headings as bold text, and `@handle` highlighted (as text, not a link). `mentions` lists the handles the server recognised as mentions; only those are highlighted, without it
 * any spelling is (preview before saving).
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
    () => (compact ? [remarkGfm, remarkFlattenDeep, [remarkMentions, mentions]] : REMARK_PLUGINS),
    [compact, mentions],
  );
  // Localised footnote labels (remark-gfm's defaults are English only): section heading and back reference.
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

// Re-render only when the text changes: parsing large documents is expensive.
export default memo(MarkdownView);
