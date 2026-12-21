// remark plugin for comments (#28): limits how deep the rendered Markdown nests. A comment of nested lists or quotes
// ("1. ".repeat(…), "> > > …") would otherwise become thousands of nested elements; deeper content is shown flat, as
// its plain text. Iterative throughout, so a deep tree cannot overflow the stack here.

/** A node of the Markdown syntax tree (mdast), as far as this plugin needs it. */
type MdNode = { type: string; value?: string; children?: MdNode[] };

/** Levels of the syntax tree below the root that are rendered as they are; real comments stay well below. */
export const MAX_MARKDOWN_DEPTH = 16;

/** Nodes whose children are inline content: a flattened child stays text there instead of becoming a paragraph. */
const PHRASING_PARENTS = new Set([
  "paragraph",
  "heading",
  "emphasis",
  "strong",
  "delete",
  "link",
  "linkReference",
  "tableCell",
]);

/** The node's text without structure, depth-first. */
export function plainText(node: MdNode): string {
  const parts: string[] = [];
  const stack: MdNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop() as MdNode;
    if (typeof current.value === "string") parts.push(current.value);
    const children = current.children ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i] as MdNode);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** `child` of `parent` as its plain text, in the form `parent` allows: text inline, a list item in a list, else a paragraph. */
function flat(parent: MdNode, child: MdNode): MdNode {
  // A table's rows and cells add at most two levels before inline content: they stay.
  if (!child.children || parent.type === "table" || parent.type === "tableRow") return child;
  const text = { type: "text", value: plainText(child) };
  if (PHRASING_PARENTS.has(parent.type)) return text;
  const paragraph = { type: "paragraph", children: [text] };
  return parent.type === "list" ? { type: "listItem", children: [paragraph] } : paragraph;
}

/** Replaces every node at `maxDepth` that has children by its plain text (`flat`). */
export function flattenDeep(tree: MdNode, maxDepth = MAX_MARKDOWN_DEPTH) {
  const stack: { node: MdNode; depth: number }[] = [{ node: tree, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: MdNode; depth: number };
    if (!node.children) continue;
    if (depth + 1 < maxDepth) {
      for (const child of node.children) stack.push({ node: child, depth: depth + 1 });
    } else {
      node.children = node.children.map((child) => flat(node, child));
    }
  }
}

/** Plugin for `remarkPlugins`: `[remarkFlattenDeep]` or `[remarkFlattenDeep, depth]`. */
export function remarkFlattenDeep(maxDepth = MAX_MARKDOWN_DEPTH) {
  return (tree: MdNode) => flattenDeep(tree, maxDepth);
}
