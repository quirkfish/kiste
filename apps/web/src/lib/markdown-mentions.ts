// remark plugin for comments: highlights `@handle` in the text. It only produces a `<span class="mention">` with the
// mention's text, no link and never HTML from the text. Which spots are mentions is decided by the same parser as on the
// server (`mentionsInText`, `MENTION_FREE_NODES` in `@kiste/core/mentions`): the server records exactly the mentions
// highlighted here.
import { type MarkdownNode, MENTION_FREE_NODES, mentionsInText } from "@kiste/core/mentions";

/** A node of the Markdown syntax tree (mdast) with the data from which mdast-util-to-hast builds an element. */
type MdNode = MarkdownNode & { data?: object; children?: MdNode[] };

const mention = (value: string): MdNode => ({
  type: "mention",
  value,
  // mdast-util-to-hast builds a `span` from this; without a handler for `mention` this is the way for custom nodes.
  data: {
    hName: "span",
    hProperties: { className: ["mention"] },
    hChildren: [{ type: "text", value }],
  },
});

/** The text split into text and mention nodes; `allowed` (lowercase handles) restricts the mentions. */
function split(value: string, allowed?: ReadonlySet<string>): MdNode[] {
  const nodes: MdNode[] = [];
  let end = 0;
  for (const match of mentionsInText(value)) {
    if (allowed && !allowed.has(match.handle)) continue;
    if (match.start > end) nodes.push({ type: "text", value: value.slice(end, match.start) });
    nodes.push(mention(value.slice(match.start, match.end)));
    end = match.end;
  }
  if (end < value.length) nodes.push({ type: "text", value: value.slice(end) });
  return nodes;
}

function visit(node: MdNode, allowed?: ReadonlySet<string>) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === "text" && child.value) return split(child.value, allowed);
    if (!MENTION_FREE_NODES.has(child.type)) visit(child, allowed);
    return [child];
  });
}

/**
 * Plugin for `remarkPlugins`: `[remarkMentions, handles]`. With `handles` (the handles the server recognized as mentions,
 * lowercase) unknown handles stay text; without it every spelling of a mention counts.
 */
export function remarkMentions(handles?: readonly string[]) {
  const allowed = handles && new Set(handles.map((handle) => handle.toLowerCase()));
  return (tree: MdNode) => visit(tree, allowed);
}
