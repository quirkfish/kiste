import type { Asset, Comment } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommentAuthor } from "@/components/comments/comment-author";
import { CommentBody } from "@/components/comments/comment-body";
import { CommentEditor } from "@/components/comments/comment-editor";
import { CommentError } from "@/components/comments/comment-error";
import { editDraft, useCommentDrafts } from "@/components/comments/drafts";
import { useDeleteComment, useUpdateComment } from "@/components/comments/use-comments";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { useFocusReturn } from "@/lib/hooks";

/** Ref-Funktion: Das Element bekommt den Fokus, sobald es erscheint. */
const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** Die Version, zu der ein Kommentar gehört; die angezeigte steht als Text, jede andere führt dorthin. */
export function VersionRef({
  asset,
  number,
  shown,
}: {
  asset: Asset;
  number: number;
  shown: number;
}) {
  const { t } = useTranslation();
  const label = t("assetDetail.versions.number", { number });
  if (number === shown) return <Badge>{label}</Badge>;
  return (
    <Link
      to="/p/$project/a/$asset"
      params={{ project: asset.projectSlug, asset: asset.slug }}
      search={{ v: number, tab: "comments" }}
      className="max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
    >
      <Badge className="hover:underline">{label}</Badge>
    </Link>
  );
}

/**
 * Ein Kommentar oder eine Antwort: Autor, Zeit, Text und, wer ihn ändern darf (`canChange`), Bearbeiten und
 * Löschen. Löschen fragt nach; scheitert es (z. B. mit 409, weil Antworten anderer darunter stehen), bleibt der
 * Kommentar, und die Meldung des Servers steht darunter. `replies` ist die Zahl der Antworten, die das Löschen
 * mitnähme; `onRemoved` meldet, dass der Kommentar gelöscht ist.
 */
export function CommentItem({
  asset,
  comment,
  canChange,
  replies = 0,
  shown,
  showVersion = false,
  onRemoved,
}: {
  asset: Asset;
  comment: Comment;
  canChange: boolean;
  replies?: number;
  shown: number;
  /** Den Versionsbezug zeigen (bei Wurzelkommentaren; Antworten gehören zur Version ihres Threads). */
  showVersion?: boolean;
  onRemoved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const drafts = useCommentDrafts();
  const editKey = editDraft(comment.id);
  // Neu aufgebaut (der Thread wechselte die Liste) ist eine angefangene Änderung noch offen.
  const [editing, setEditing] = useState(() => drafts.has(editKey));
  const closeEditor = () => {
    drafts.delete(editKey);
    setEditing(false);
  };
  const [confirming, setConfirming] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const update = useUpdateComment(comment.id);
  const remove = useDeleteComment(comment.id, onRemoved);
  useFocusReturn(editing, editButton);
  useFocusReturn(confirming, deleteButton);
  const when = (iso: string) => formatDateTime(iso, i18n.resolvedLanguage);
  // Hat jemand anderes als der Autor den Text geändert (Moderation durch einen Admin), steht der Name dabei.
  const editedByOther = comment.editedBy != null && comment.editedBy.id !== comment.author?.id;

  return (
    <div className="grid gap-1.5">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
        <CommentAuthor author={comment.author} />
        <time dateTime={comment.createdAt}>{when(comment.createdAt)}</time>
        {comment.editedAt && (
          <span title={when(comment.editedAt)}>
            {editedByOther
              ? t("comments.editedBy", { name: comment.editedBy?.name })
              : t("comments.edited")}
          </span>
        )}
        {showVersion && <VersionRef asset={asset} number={comment.version} shown={shown} />}
      </p>
      {editing && canChange ? (
        <CommentEditor
          label={t("comments.editLabel")}
          project={asset.projectSlug}
          initial={comment.body}
          draftKey={editKey}
          submitLabel={t("common.save")}
          pending={update.isPending}
          error={update.error}
          onSubmit={(body) =>
            // Unverändert (der Editor reicht den Text getrimmt weiter): nichts zu speichern.
            body === comment.body.trim()
              ? closeEditor()
              : update.mutate(body, { onSuccess: closeEditor })
          }
          onCancel={closeEditor}
        />
      ) : (
        <CommentBody text={comment.body} mentions={comment.mentions} />
      )}
      {canChange &&
        !editing &&
        (confirming ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm">
              {replies > 0
                ? t("comments.deleteConfirmReplies", { count: replies })
                : t("comments.deleteConfirm")}
            </p>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onError: () => setConfirming(false) })}
            >
              {t("comments.delete")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              // Beim Öffnen steht der Fokus auf der ungefährlichen Wahl.
              ref={focusOnMount}
              onClick={() => setConfirming(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        ) : (
          // Die Schaltflächen ohne Rahmen rücken nach links, damit ihr Text mit dem Kommentar fluchtet.
          <div className="-ml-2.5 flex flex-wrap gap-1">
            <Button
              ref={editButton}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                update.reset();
                setEditing(true);
              }}
            >
              {t("comments.edit")}
            </Button>
            <Button
              ref={deleteButton}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                remove.reset();
                setConfirming(true);
              }}
            >
              {t("comments.delete")}
            </Button>
          </div>
        ))}
      <CommentError error={remove.error} />
    </div>
  );
}
