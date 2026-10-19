// @Erwähnungen in Kommentaren: Vervollständigung beim Tippen und Hervorhebung im gerenderten Text.
import { HANDLE_MAX_LENGTH } from "@kiste/core";

/** Wo der Cursor in einer Erwähnung steht: `start` ist die Position des `@`, `prefix` der Text danach bis zum Cursor. */
export type MentionTrigger = { start: number; prefix: string };

/** Ein `@` am Wortanfang (nicht in `name@host.de`), gefolgt von Buchstaben, Ziffern und Bindestrichen bis zum Cursor. */
const TRIGGER = /(?<![\p{L}\p{N}_.@-])@([a-z0-9-]*)$/iu;

/**
 * Steht der Cursor (`caret`) in einer angefangenen Erwähnung? Dann sagt das Ergebnis, wo sie beginnt und was
 * schon getippt ist; auch ein einzelnes `@` zählt (der Server liefert dann alle). Sonst `null`.
 */
export function mentionTrigger(text: string, caret: number): MentionTrigger | null {
  const match = TRIGGER.exec(text.slice(0, caret));
  const prefix = match?.[1];
  if (!match || prefix === undefined || prefix.length > HANDLE_MAX_LENGTH) return null;
  return { start: match.index, prefix };
}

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

/**
 * Eine fertige Erwähnung im Text; wie auf dem Server (`mentionedHandles` in `@kiste/core/db`): `@` nicht mitten in
 * einem Wort, Handle aus Kleinbuchstaben, Ziffern und einzelnen Bindestrichen, ohne Groß/klein.
 */
export const MENTION = /(?<![\p{L}\p{N}_.@-])@([a-z0-9]+(?:-[a-z0-9]+)*)(?![\p{L}\p{N}_])/giu;
