// remark-Plugin für Kommentare: hebt `@handle` im Text hervor. Es entsteht nur ein `<span class="mention">` mit dem
// Text der Erwähnung, kein Link und nie HTML aus dem Text.
import { MENTION } from "@/lib/mentions";

/** Ein Knoten des Markdown-Syntaxbaums (mdast), nur mit den Feldern, die das Plugin braucht. */
type MdNode = { type: string; value?: string; children?: MdNode[]; data?: object };

/** Knoten, in denen `@handle` Text bleibt: Code, Links (kein Link im Link) und rohes HTML. */
const LITERAL = new Set(["code", "inlineCode", "html", "link", "linkReference", "definition"]);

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
  for (const match of value.matchAll(MENTION)) {
    const handle = match[1]?.toLowerCase();
    if (!handle || (allowed && !allowed.has(handle))) continue;
    if (match.index > end) nodes.push({ type: "text", value: value.slice(end, match.index) });
    nodes.push(mention(match[0]));
    end = match.index + match[0].length;
  }
  if (end < value.length) nodes.push({ type: "text", value: value.slice(end) });
  return nodes;
}

function visit(node: MdNode, allowed?: ReadonlySet<string>) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === "text" && child.value) return split(child.value, allowed);
    if (!LITERAL.has(child.type)) visit(child, allowed);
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
