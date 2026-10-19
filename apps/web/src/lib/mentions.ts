// @Erwähnungen in Kommentaren: Vervollständigung beim Tippen. Was als Erwähnung gilt, entscheidet derselbe Parser wie
// auf dem Server (`mentionTrigger`, `mentionsInText` in `@kiste/core/mentions`); hier steht nur das Einfügen.
import type { MentionTrigger } from "@kiste/core/mentions";

export { type MentionTrigger, mentionTrigger } from "@kiste/core/mentions";

/**
 * Setzt `@handle` an die Stelle der angefangenen Erwähnung (von `trigger.start` bis `caret`), gefolgt von einem
 * Leerzeichen, außer es steht schon eins dahinter. Der neue Cursor steht hinter dem Leerzeichen.
 */
export function insertMention(
  text: string,
  trigger: MentionTrigger,
  caret: number,
  handle: string,
) {
  const after = text.slice(caret);
  const space = /^\s/.test(after) ? "" : " ";
  const mention = `@${handle}${space}`;
  return {
    text: text.slice(0, trigger.start) + mention + after,
    caret: trigger.start + `@${handle} `.length,
  };
}
