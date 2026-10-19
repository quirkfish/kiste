// remark-Plugin für Kommentare: hebt `@handle` im Text hervor. Es entsteht nur ein `<span class="mention">` mit dem
// Text der Erwähnung, kein Link und nie HTML aus dem Text. Welche Stellen Erwähnungen sind, entscheidet derselbe Parser
// wie auf dem Server (`mentionsInText`, `MENTION_FREE_NODES` in `@kiste/core/mentions`): Der Server merkt sich genau die
// Erwähnungen, die hier hervorgehoben sind.
import { type MarkdownNode, MENTION_FREE_NODES, mentionsInText } from "@kiste/core/mentions";

/** Ein Knoten des Markdown-Syntaxbaums (mdast) mit den Daten, aus denen mdast-util-to-hast ein Element baut. */
type MdNode = MarkdownNode & { data?: object; children?: MdNode[] };

const mention = (value: string): MdNode => ({
  type: "mention",
  value,
  // mdast-util-to-hast baut daraus ein `span`; ohne Handler für `mention` ist das der Weg für eigene Knoten.
  data: {
    hName: "span",
    hProperties: { className: ["mention"] },
    hChildren: [{ type: "text", value }],
  },
});

/** Der Text, zerlegt in Text- und Erwähnungsknoten; `allowed` (kleingeschriebene Handles) beschränkt die Erwähnungen. */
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
 * Plugin für `remarkPlugins`: `[remarkMentions, handles]`. Mit `handles` (die Handles, die der Server als Erwähnung
 * erkannt hat, Kleinbuchstaben) bleiben unbekannte Handles Text; ohne gilt jede Schreibweise einer Erwähnung.
 */
export function remarkMentions(handles?: readonly string[]) {
  const allowed = handles && new Set(handles.map((handle) => handle.toLowerCase()));
  return (tree: MdNode) => visit(tree, allowed);
}
