import type { Asset, Comment, User, Version } from "@quirkfish/kiste-api";
import { CircleCheckIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
import { PinHead } from "@/components/pins/pin-head";
import { PinSnippet } from "@/components/pins/pin-snippet";
import { usePins } from "@/components/pins/pins-provider";
import { Button } from "@/components/ui/button";
import { useCan, useRole } from "@/lib/can";
import { fixingVersions, mayChange, type Thread } from "@/lib/comments";
import { formatDateTime } from "@/lib/format";
import { useFocusReturn } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/** Who resolved it when, and in which version it is fixed. */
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
 * A thread: the root comment with its replies. An open one can be replied to and resolved (if there are later
 * versions, optionally with the one that fixes it), a resolved one reopened; when resolved or reopened the thread moves
 * to the other list, which `onMoved` reports (focus then needs a new target). Replies and edits in progress survive the
 * move (`drafts.tsx`). If the thread has a location (F-53), its header (number, location) sits above the comment and the
 * excerpt of the spot on the right; it and its marker in the viewer highlight each other when pointer or focus is on
 * either, and a click on the marker brings focus here. Reply, resolve and reopen require the commenter role; editing
 * and deleting are governed by `mayChange` (own from commenter, others' by the project admin). `targeted`: the page
 * jumps to this thread (link with `?thread=`); it scrolls into view, receives focus and stays highlighted.
 */
export function CommentThread({
  asset,
  thread,
  versions,
  shown,
  me,
  targeted = false,
  onMoved,
}: {
  asset: Asset;
  thread: Thread;
  versions: readonly Version[];
  /** Number of the displayed version. */
  shown: number;
  me: User | null | undefined;
  targeted?: boolean;
  onMoved: () => void;
}) {
  const { t } = useTranslation();
  const { root, replies } = thread;
  const resolved = root.state === "resolved";
  // Later candidates of a set are not revisions that fix something: there is nothing to choose there.
  const fixes = asset.kind === "candidate_set" ? [] : fixingVersions(versions, root.version);
  const drafts = useCommentDrafts();
  const replyKey = replyDraft(root.id);
  // When rebuilt (the thread switched lists), a reply in progress is still open.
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
  const { role } = useRole(asset.projectSlug);
  const mayComment = useCan(asset.projectSlug, "comment");
  useFocusReturn(replying, replyButton);
  useFocusReturn(resolving, resolveButton);

  const pins = usePins();
  const pin = pins?.pinOf(root.id);
  const selection = pins?.selected;
  const selected = selection?.id === root.id;
  const active = selected || pins?.hovered === root.id;
  const item = useRef<HTMLLIElement>(null);
  // A click on the marker (or `select` with `thread`) brings focus here and shows the thread.
  useEffect(() => {
    if (selection?.id !== root.id || selection.focus !== "thread") return;
    item.current?.scrollIntoView?.({ block: "nearest" });
    item.current?.focus({ preventScroll: true });
  }, [selection, root.id]);
  // The jump from the URL: once on appearance (or when the thread becomes the target).
  useEffect(() => {
    if (!targeted) return;
    item.current?.scrollIntoView?.({ block: "start" });
    item.current?.focus({ preventScroll: true });
  }, [targeted]);
  const version = versions.find((candidate) => candidate.number === root.version);

  const rootItem = (
    <CommentItem
      asset={asset}
      comment={root}
      canChange={mayChange(me, root, role)}
      replies={replies.length}
      shown={shown}
      showVersion
      onRemoved={onMoved}
    />
  );

  return (
    <li
      ref={item}
      id={`thread-${root.id}`}
      tabIndex={targeted ? -1 : undefined}
      data-targeted={targeted || undefined}
      className={cn(
        "grid gap-2 rounded-lg border p-2.5",
        (pin || targeted) && "outline-none focus-visible:ring-3 focus-visible:ring-ring",
        (active || targeted) && "border-signal ring-1 ring-signal",
      )}
      // Only located threads are linked to a marker; those without a location stay as they were.
      {...(pins &&
        pin && {
          tabIndex: -1,
          "aria-current": selected ? ("true" as const) : undefined,
          "data-active": active || undefined,
          onPointerEnter: () => pins.hover(root.id),
          onPointerLeave: () => pins.hover(null),
          onFocus: () => {
            if (!selected) pins.select(root.id);
          },
        })}
    >
      {pins && pin ? (
        <div className="flex items-start gap-3">
          <div className="grid min-w-0 flex-1 gap-2">
            <PinHead pin={pin} shown={shown} />
            {rootItem}
          </div>
          {pin.anchor.kind === "point" && version && (
            <PinSnippet
              asset={asset}
              version={version}
              anchor={pin.anchor}
              number={pin.number}
              state={resolved ? "resolved" : "open"}
            />
          )}
        </div>
      ) : (
        rootItem
      )}
      {replies.length > 0 && (
        <ul className="grid gap-3 border-l pl-3" aria-label={t("comments.replies")}>
          {replies.map((reply) => (
            <li key={reply.id}>
              <CommentItem
                asset={asset}
                comment={reply}
                canChange={mayChange(me, reply, role)}
                shown={shown}
                onRemoved={onMoved}
              />
            </li>
          ))}
        </ul>
      )}
      {resolved && <ResolvedInfo asset={asset} root={root} shown={shown} />}
      {mayComment && replying && (
        <CommentEditor
          label={t("comments.replyLabel")}
          project={asset.projectSlug}
          draftKey={replyKey}
          submitLabel={t("comments.reply")}
          pending={create.isPending}
          error={create.error}
          onSubmit={(body) => create.mutate({ body, parentId: root.id }, { onSuccess: closeReply })}
          onCancel={closeReply}
        />
      )}
      {mayComment && resolving && (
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
      {mayComment && !replying && !resolving && (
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
                  // Without a later version there is nothing to choose: one click is enough.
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
