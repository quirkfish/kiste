import type { Asset, Comment, User, Version } from "@kiste/api";
import { CircleCheckIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommentAuthor } from "@/components/comments/comment-author";
import { CommentEditor } from "@/components/comments/comment-editor";
import { CommentError } from "@/components/comments/comment-error";
import { CommentItem, VersionRef } from "@/components/comments/comment-item";
import { replyDraft, useCommentDrafts } from "@/components/comments/drafts";
import {
  useCreateComment,
  useReopenComment,
  useResolveComment,
} from "@/components/comments/use-comments";
import { SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { fixingVersions, mayChange, type Thread } from "@/lib/comments";
import { formatDateTime } from "@/lib/format";
import { useFocusReturn } from "@/lib/hooks";

/** Wer wann erledigt hat und in welcher Version es behoben ist. */
function ResolvedInfo({ asset, root, shown }: { asset: Asset; root: Comment; shown: number }) {
  const { t, i18n } = useTranslation();
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
      <CircleCheckIcon
        className="size-3.5 shrink-0 text-green-600 dark:text-green-400"
        aria-hidden
      />
      <span>{t("comments.resolvedBy")}</span>
      <CommentAuthor author={root.resolvedBy} />
      {root.resolvedAt && (
        <time dateTime={root.resolvedAt}>
          {formatDateTime(root.resolvedAt, i18n.resolvedLanguage)}
        </time>
      )}
      {root.resolvedInVersion !== null && (
        <>
          <span>{t("comments.fixedInVersion")}</span>
          <VersionRef asset={asset} number={root.resolvedInVersion} shown={shown} />
        </>
      )}
    </p>
  );
}

/**
 * Ein Thread: der Wurzelkommentar mit seinen Antworten. Ein offener lässt sich beantworten und erledigen
 * (gibt es spätere Versionen, wahlweise mit der, die ihn behebt), ein erledigter wieder öffnen; erledigt oder
 * geöffnet wandert der Thread in die andere Liste, `onMoved` meldet das (der Fokus braucht dann ein neues Ziel).
 * Angefangene Antworten und Änderungen überstehen den Umzug (`drafts.tsx`).
 */
export function CommentThread({
  asset,
  thread,
  versions,
  shown,
  me,
  onMoved,
}: {
  asset: Asset;
  thread: Thread;
  versions: readonly Version[];
  /** Nummer der angezeigten Version. */
  shown: number;
  me: User | null | undefined;
  onMoved: () => void;
}) {
  const { t } = useTranslation();
  const { root, replies } = thread;
  const resolved = root.state === "resolved";
  // Spätere Kandidaten eines Sets sind keine Fassungen, die etwas beheben: Dort gibt es nichts zu wählen.
  const fixes = asset.kind === "candidate_set" ? [] : fixingVersions(versions, root.version);
  const drafts = useCommentDrafts();
  const replyKey = replyDraft(root.id);
  // Neu aufgebaut (der Thread wechselte die Liste) ist eine angefangene Antwort noch offen.
  const [replying, setReplying] = useState(() => drafts.has(replyKey));
  const closeReply = () => {
    drafts.delete(replyKey);
    setReplying(false);
  };
  const [resolving, setResolving] = useState(false);
  const [fixedIn, setFixedIn] = useState("");
  const replyButton = useRef<HTMLButtonElement>(null);
  const resolveButton = useRef<HTMLButtonElement>(null);
  const create = useCreateComment(asset.id);
  const resolve = useResolveComment(root.id, onMoved);
  const reopen = useReopenComment(root.id, onMoved);
  useFocusReturn(replying, replyButton);
  useFocusReturn(resolving, resolveButton);

  return (
    <li className="grid gap-2 rounded-lg border p-2.5">
      <CommentItem
        asset={asset}
        comment={root}
        canChange={mayChange(me, root)}
        replies={replies.length}
        shown={shown}
        showVersion
        onRemoved={onMoved}
      />
      {replies.length > 0 && (
        <ul className="grid gap-3 border-l pl-3" aria-label={t("comments.replies")}>
          {replies.map((reply) => (
            <li key={reply.id}>
              <CommentItem
                asset={asset}
                comment={reply}
                canChange={mayChange(me, reply)}
                shown={shown}
                onRemoved={onMoved}
              />
            </li>
          ))}
        </ul>
      )}
      {resolved && <ResolvedInfo asset={asset} root={root} shown={shown} />}
      {replying && (
        <CommentEditor
          label={t("comments.replyLabel")}
          draftKey={replyKey}
          submitLabel={t("comments.reply")}
          pending={create.isPending}
          error={create.error}
          onSubmit={(body) => create.mutate({ body, parentId: root.id }, { onSuccess: closeReply })}
          onCancel={closeReply}
        />
      )}
      {resolving && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            resolve.mutate(fixedIn ? Number(fixedIn) : undefined);
          }}
        >
          <SelectField
            label={t("comments.fixedIn")}
            value={fixedIn}
            onChange={(event) => setFixedIn(event.target.value)}
            className="w-auto"
          >
            <option value="">{t("comments.fixedInNone")}</option>
            {fixes.map((version) => (
              <option key={version.id} value={version.number}>
                {t("assetDetail.versions.number", { number: version.number })}
              </option>
            ))}
          </SelectField>
          <Button type="submit" size="sm" disabled={resolve.isPending}>
            {t("comments.resolve")}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setResolving(false)}>
            {t("common.cancel")}
          </Button>
        </form>
      )}
      {!replying && !resolving && (
        <div className="flex flex-wrap gap-1">
          {resolved ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reopen.isPending}
              onClick={() => reopen.mutate()}
            >
              {t("comments.reopen")}
            </Button>
          ) : (
            <>
              <Button
                ref={replyButton}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  create.reset();
                  setReplying(true);
                }}
              >
                {t("comments.reply")}
              </Button>
              <Button
                ref={resolveButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={resolve.isPending}
                onClick={() => {
                  resolve.reset();
                  // Ohne spätere Version gibt es nichts zu wählen: ein Tipp genügt.
                  if (fixes.length === 0) resolve.mutate(undefined);
                  else setResolving(true);
                }}
              >
                {t("comments.resolve")}
              </Button>
            </>
          )}
        </div>
      )}
      <CommentError error={resolve.error ?? reopen.error} />
    </li>
  );
}
