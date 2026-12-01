const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] ?? e);

/**
 * Splits a server snippet (matches in `<mark>`, everything else HTML-escaped) into text pieces.
 * The text is never inserted as HTML but rendered as text nodes.
 */
export function parseHighlight(html: string): { text: string; mark: boolean }[] {
  const parts: { text: string; mark: boolean }[] = [];
  let end = 0;
  for (const match of html.matchAll(/<mark>(.*?)<\/mark>/gs)) {
    const start = match.index ?? 0;
    if (start > end) parts.push({ text: decode(html.slice(end, start)), mark: false });
    parts.push({ text: decode(match[1] ?? ""), mark: true });
    end = start + match[0].length;
  }
  if (end < html.length) parts.push({ text: decode(html.slice(end)), mark: false });
  return parts;
}

/** A snippet's text without highlighting. */
export const plainText = (html: string) =>
  parseHighlight(html)
    .map((part) => part.text)
    .join("");

/** Snippet with highlighted matches. */
export function Highlight({ html }: { html: string }) {
  return parseHighlight(html).map((part, i) =>
    part.mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces are static and have no identity of their own
      <mark key={i} className="rounded-sm bg-signal/10 px-0.5 text-signal dark:bg-signal/20">
        {part.text}
      </mark>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above
      <span key={i}>{part.text}</span>
    ),
  );
}
