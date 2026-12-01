// Drafts of a panel's comment editors (replies, edits), kept outside the components: when a thread switches between
// open and resolved, it moves to the other list and React rebuilds it; without this store, text in progress would be
// lost. An editor that had focus during the move gets it back; one without focus takes it from no one.
import { createContext, type ReactNode, use, useRef, useState } from "react";
import type { Thread } from "@/lib/comments";

/** An open editor: its text and whether it had focus at its last unmount (typing means it has it). */
type Draft = { readonly text: string; readonly focused: boolean };

/**
 * Open editors by key (`replyDraft`, `editDraft`); not React state, typing re-renders nothing. Whoever reads it during
 * render (`holdsDraft`) can therefore only rely on the moment, not on being re-rendered when an editor closes.
 */
export type CommentDrafts = Map<string, Draft>;

const Drafts = createContext<CommentDrafts | null>(null);

/** Holds the drafts for everything below, as long as the panel is mounted. */
export function CommentDraftsProvider({ children }: { children: ReactNode }) {
  const [drafts] = useState<CommentDrafts>(() => new Map());
  return <Drafts value={drafts}>{children}</Drafts>;
}

/** The panel's drafts; without a panel (rendered on its own) a separate store per component. */
export function useCommentDrafts(): CommentDrafts {
  const own = useRef<CommentDrafts>(null);
  own.current ??= new Map();
  return use(Drafts) ?? own.current;
}

/** Keys of a thread's reply editor and of a comment's editor. */
export const replyDraft = (rootId: string) => `reply:${rootId}`;
export const editDraft = (commentId: string) => `edit:${commentId}`;

/** Does the thread have an open editor (reply or edit of one of its comments)? */
export const holdsDraft = (drafts: CommentDrafts, thread: Thread) =>
  drafts.has(replyDraft(thread.root.id)) ||
  [thread.root, ...thread.replies].some((comment) => drafts.has(editDraft(comment.id)));
