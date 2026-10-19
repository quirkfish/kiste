// Entwürfe der Kommentar-Editoren eines Panels (Antworten, Bearbeiten), außerhalb der Komponenten: Wechselt ein Thread
// zwischen offen und erledigt, wandert er in die andere Liste, und React baut ihn neu auf; ohne diesen Speicher wären
// angefangene Texte dann weg. Ein Editor, der beim Umzug den Fokus hatte, bekommt ihn zurück; einer ohne Fokus nimmt ihn
// niemandem weg.
import { createContext, type ReactNode, use, useRef, useState } from "react";
import type { Thread } from "@/lib/comments";

/** Ein offener Editor: sein Text und ob er beim letzten Abbau den Fokus hatte (Tippen heißt: er hat ihn). */
type Draft = { readonly text: string; readonly focused: boolean };

/**
 * Offene Editoren nach Schlüssel (`replyDraft`, `editDraft`); kein React-Zustand, Tippen rendert nichts neu. Wer ihn
 * beim Rendern liest (`holdsDraft`), darf sich daher nur auf den Moment verlassen, nicht darauf, neu gerendert zu werden,
 * wenn ein Editor schließt.
 */
export type CommentDrafts = Map<string, Draft>;

const Drafts = createContext<CommentDrafts | null>(null);

/** Hält die Entwürfe für alles darunter, solange das Panel steht. */
export function CommentDraftsProvider({ children }: { children: ReactNode }) {
  const [drafts] = useState<CommentDrafts>(() => new Map());
  return <Drafts value={drafts}>{children}</Drafts>;
}

/** Die Entwürfe des Panels; ohne Panel (einzeln gerendert) ein eigener Speicher je Komponente. */
export function useCommentDrafts(): CommentDrafts {
  const own = useRef<CommentDrafts>(null);
  own.current ??= new Map();
  return use(Drafts) ?? own.current;
}

/** Schlüssel des Antwort-Editors eines Threads und des Editors eines Kommentars. */
export const replyDraft = (rootId: string) => `reply:${rootId}`;
export const editDraft = (commentId: string) => `edit:${commentId}`;

/** Hat der Thread einen offenen Editor (Antwort oder Bearbeiten eines seiner Kommentare)? */
export const holdsDraft = (drafts: CommentDrafts, thread: Thread) =>
  drafts.has(replyDraft(thread.root.id)) ||
  [thread.root, ...thread.replies].some((comment) => drafts.has(editDraft(comment.id)));
