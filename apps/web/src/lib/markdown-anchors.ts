// Targets for in-page links in rendered Markdown: headings get an ID as on GitHub, footnotes get theirs from
// remark-rehype. Both with the prefix `user-content-`, so a document's ID does not overwrite a page variable (DOM
// clobbering: `# analytics` would otherwise become `window.analytics`).

/** As for remark-rehype's footnotes (`clobberPrefix`). */
export const ANCHOR_PREFIX = "user-content-";

/**
 * A heading's ID as on GitHub: lowercase, only letters, digits, `_` and `-`, spaces as `-`; `undefined` if nothing is
 * left.
 */
export function headingSlug(text: string): string | undefined {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replaceAll(" ", "-");
  return slug || undefined;
}

/** A node of the HTML syntax tree (hast), with only the fields the plugin needs. */
type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

const textOf = (node: HastNode): string => node.value ?? node.children?.map(textOf).join("") ?? "";

/**
 * rehype plugin for `rehypePlugins`: gives every heading without an ID its own (`headingSlug` with prefix); equal
 * headings count up (`intro`, `intro-1`, `intro-2`), as on GitHub.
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
 * The target of an in-page link (`id` without `#`) below `root`, the Markdown document: first the ID itself (footnotes
 * already carry the prefix in the link), then with prefix (headings). Only the document is searched: on a page with
 * several (comments with footnotes) the same ID occurs more than once.
 */
export function findAnchor(root: Element, id: string): Element | undefined {
  const candidates = [...root.querySelectorAll("[id]")];
  return (
    candidates.find((element) => element.id === id) ??
    candidates.find((element) => element.id === `${ANCHOR_PREFIX}${id}`)
  );
}
