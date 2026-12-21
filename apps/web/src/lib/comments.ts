// Comments as threads: grouping, filtering and the rules for who may do what.

import { roleAllows } from "@kiste/core";
import type { Comment, ProjectRole, User, Version } from "@quirkfish/kiste-api";

/** A root comment with its replies, oldest first. */
export type Thread = { root: Comment; replies: Comment[] };

/** Groups an asset's comments (oldest first) into threads; the order of the roots stays. */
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
 * May `me` with role `role` in the comment's project edit or delete it? As on the server (ADR 0016): global admins and
 * project admins of the project any comment, everyone else only their own and only from commenter up. Someone who is a
 * viewer after a role change keeps their comments but can no longer edit them. Without a role (still loading, not a
 * member) only global admins.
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

/** Versions that can resolve a comment on `commentVersion`: the later ones, newest first. */
export const fixingVersions = (versions: readonly Version[], commentVersion: number) =>
  versions.filter((version) => version.number > commentVersion).sort((a, b) => b.number - a.number);
