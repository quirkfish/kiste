// Kommentare als Threads: Gruppieren, Filtern und die Regeln, wer was darf.
import type { Comment, User, Version } from "@kiste/api";

/** Ein Wurzelkommentar mit seinen Antworten, älteste zuerst. */
export type Thread = { root: Comment; replies: Comment[] };

/** Gruppiert die Kommentare eines Assets (älteste zuerst) zu Threads; die Reihenfolge der Wurzeln bleibt. */
export function buildThreads(comments: readonly Comment[]): Thread[] {
  const replies = new Map<string, Comment[]>();
  for (const comment of comments) {
    if (comment.parentId !== null) {
      replies.set(comment.parentId, [...(replies.get(comment.parentId) ?? []), comment]);
    }
  }
  return comments
    .filter((comment) => comment.parentId === null)
    .map((root) => ({ root, replies: replies.get(root.id) ?? [] }));
}

/** Darf `me` den Kommentar ändern oder löschen? Wie auf dem Server: eigene Kommentare, Admins auch fremde. */
export function mayChange(me: User | null | undefined, comment: Comment): boolean {
  if (!me) return false;
  return me.isAdmin || (comment.author !== null && comment.author.id === me.id);
}

/** Versionen, die einen Kommentar zu `commentVersion` beheben können: die späteren, neueste zuerst. */
export const fixingVersions = (versions: readonly Version[], commentVersion: number) =>
  versions.filter((version) => version.number > commentVersion).sort((a, b) => b.number - a.number);
