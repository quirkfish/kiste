// Kommentare als Threads: Gruppieren, Filtern und die Regeln, wer was darf.
import type { Comment, ProjectRole, User, Version } from "@kiste/api";
import { roleAllows } from "@kiste/core";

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

/**
 * Darf `me` mit der Rolle `role` im Projekt des Kommentars ihn ändern oder löschen? Wie auf dem Server (ADR 0016):
 * globale Admins und Projekt-Admins des Projekts jeden, sonst nur den eigenen und nur ab Kommentator. Wer nach einem
 * Rollenwechsel Betrachter ist, behält seine Kommentare, ändert sie aber nicht mehr. Ohne Rolle (lädt noch, kein
 * Mitglied) nur globale Admins.
 */
export function mayChange(
  me: User | null | undefined,
  comment: Comment,
  role: ProjectRole | undefined,
): boolean {
  if (!me) return false;
  if (me.isAdmin || role === "project_admin") return true;
  const own = comment.author !== null && comment.author.id === me.id;
  return own && !!role && roleAllows(role, "comment");
}

/** Versionen, die einen Kommentar zu `commentVersion` beheben können: die späteren, neueste zuerst. */
export const fixingVersions = (versions: readonly Version[], commentVersion: number) =>
  versions.filter((version) => version.number > commentVersion).sort((a, b) => b.number - a.number);
