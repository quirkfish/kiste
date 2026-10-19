// Ziele für In-Page-Links in gerendertem Markdown: Überschriften bekommen eine Kennung wie auf GitHub, Fußnoten haben
// sie von remark-rehype. Beide mit dem Präfix `user-content-`, damit die Kennung eines Dokuments keine Variable der Seite
// überschreibt (DOM clobbering: `# analytics` wäre sonst `window.analytics`).

/** Wie bei den Fußnoten von remark-rehype (`clobberPrefix`). */
export const ANCHOR_PREFIX = "user-content-";

/**
 * Die Kennung einer Überschrift wie bei GitHub: klein, nur Buchstaben, Ziffern, `_` und `-`, Leerzeichen als `-`;
 * `undefined`, wenn nichts übrig bleibt.
 */
export function headingSlug(text: string): string | undefined {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replaceAll(" ", "-");
  return slug || undefined;
}

/** Ein Knoten des HTML-Syntaxbaums (hast), nur mit den Feldern, die das Plugin braucht. */
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const textOf = (node: HastNode): string => node.value ?? node.children?.map(textOf).join("") ?? "";

/**
 * rehype-Plugin für `rehypePlugins`: gibt jeder Überschrift ohne Kennung ihre (`headingSlug` mit Präfix); gleiche
 * Überschriften zählen hoch (`intro`, `intro-1`, `intro-2`), wie auf GitHub.
 */
export function rehypeHeadingIds() {
  return (tree: HastNode) => {
    const used = new Map<string, number>();
    const visit = (node: HastNode) => {
      for (const child of node.children ?? []) {
        if (child.type !== "element") continue;
        const slug =
          child.tagName && /^h[1-6]$/.test(child.tagName) && !child.properties?.id
            ? headingSlug(textOf(child))
            : undefined;
        if (slug) {
          const count = used.get(slug) ?? 0;
          used.set(slug, count + 1);
          const id = `${ANCHOR_PREFIX}${count === 0 ? slug : `${slug}-${count}`}`;
          child.properties = { ...child.properties, id };
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

/**
 * Das Ziel eines In-Page-Links (`id` ohne `#`) unterhalb von `root`, dem Markdown-Dokument: erst die Kennung selbst
 * (Fußnoten tragen das Präfix schon in der Adresse), dann mit Präfix (Überschriften). Gesucht wird nur im Dokument:
 * Auf einer Seite mit mehreren (Kommentare mit Fußnoten) gibt es dieselbe Kennung mehrfach.
 */
export function findAnchor(root: Element, id: string): Element | undefined {
  const candidates = [...root.querySelectorAll("[id]")];
  return (
    candidates.find((element) => element.id === id) ??
    candidates.find((element) => element.id === `${ANCHOR_PREFIX}${id}`)
  );
}
