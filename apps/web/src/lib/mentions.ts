// @mentions in comments: completion while typing. What counts as a mention is decided by the same parser as on the
// server (`mentionTrigger`, `mentionsInText` in `@kiste/core/mentions`); only the insertion lives here.
import type { MentionTrigger } from "@kiste/core/mentions";

export { type MentionTrigger, mentionTrigger } from "@kiste/core/mentions";

/**
 * Puts `@handle` in place of the started mention (from `trigger.start` to `caret`), followed by a space unless one is
 * already there. The new caret sits after the space.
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
