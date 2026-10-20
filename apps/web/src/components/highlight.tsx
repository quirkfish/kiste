const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e] ?? e);

/**
 * Zerlegt eine Fundstelle des Servers (Treffer in `<mark>`, alles andere HTML-escaped) in Textstücke.
 * Der Text wird nie als HTML eingesetzt, sondern als Text-Knoten gerendert.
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

/** Der Text einer Fundstelle ohne Hervorhebung. */
export const plainText = (html: string) =>
  parseHighlight(html)
    .map((part) => part.text)
    .join("");

/** Fundstelle mit hervorgehobenen Treffern. */
export function Highlight({ html }: { html: string }) {
  return parseHighlight(html).map((part, i) =>
    part.mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: Stücke sind statisch und haben keine eigene Identität
      <mark key={i} className="rounded-sm bg-signal/10 px-0.5 text-signal dark:bg-signal/20">
        {part.text}
      </mark>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: wie oben
      <span key={i}>{part.text}</span>
    ),
  );
}
