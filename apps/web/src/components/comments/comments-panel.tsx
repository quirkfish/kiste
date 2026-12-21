import type { Asset, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronRightIcon, MessageSquarePlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { commentsQuery, meQuery, statusChangesQuery } from "@/api";
import { Panel } from "@/components/asset-detail/panel";
import { CommentEditor } from "@/components/comments/comment-editor";
import { CommentThread } from "@/components/comments/comment-thread";
import { CommentDraftsProvider, holdsDraft, useCommentDrafts } from "@/components/comments/drafts";
import { useCreateComment } from "@/components/comments/use-comments";
import { PhoneSheet } from "@/components/phone-sheet";
import { usePins } from "@/components/pins/pins-provider";
import { useShortcuts } from "@/components/shortcuts";
import { ErrorState, LoadingState } from "@/components/states";
import { StatusEntry } from "@/components/status/status-entry";
import { Button } from "@/components/ui/button";
import { useCan } from "@/lib/can";
import { buildThreads, type Thread } from "@/lib/comments";
import { hardError } from "@/lib/errors";
import { useFocusReturn } from "@/lib/hooks";
import { anchorWhere } from "@/lib/pins";
import { timeline } from "@/lib/status";

/** Key that opens the editor. */
const COMPOSE_KEY = "c";

/**
 * Comments on the asset (F-50, F-51): the threads of the displayed version, with the "All versions" toggle those of
 * all versions; resolved threads are collapsed. New comments on the displayed version are created here too, via the
 * button or with `c`. Reply, edit, delete, resolve and reopen are on the threads. Status changes with a reason appear as
 * separate read-only entries between the open threads, ordered by time; they are not comments. Writing (button,
 * editor, `c`) requires the commenter role. `target` is a thread the page jumps to (from the URL): it scrolls into view
 * and receives focus, even if it belongs to another version (then the panel shows all versions) or is resolved.
 * `onReveal` is called when the panel must come into view (`c` opens the editor); a page with tabs then opens
 * "Comments".
 */
export function CommentsPanel(props: {
  asset: Asset;
  versions: readonly Version[];
  /** The displayed version. */
  shown: Version;
  target?: string;
  onReveal?: () => void;
  className?: string;
}) {
  return (
    <CommentDraftsProvider>
      <Comments {...props} />
    </CommentDraftsProvider>
  );
}

function Comments({
  asset,
  versions,
  shown,
  target,
  onReveal,
  className,
}: {
  asset: Asset;
  versions: readonly Version[];
  shown: Version;
  target?: string;
  onReveal?: () => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  const drafts = useCommentDrafts();
  const pins = usePins();
  const place = pins?.draft ?? null;
  const me = useQuery(meQuery).data;
  const comments = useQuery(commentsQuery(asset.id));
  const statusChanges = useQuery(statusChangesQuery(asset.id)).data;
  const create = useCreateComment(asset.id);
  const mayComment = useCan(asset.projectSlug, "comment");
  const [allVersions, setAllVersions] = useState(false);
  const [composing, setComposing] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const resolvedId = useId();
  const composeButton = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editorBox = useRef<HTMLFieldSetElement>(null);
  useFocusReturn(composing, composeButton);

  // On desktop the editor sits in the panel, possibly below the fold: it should scroll into view when it opens (on phones
  // it is a bottom sheet and is visible anyway).
  useEffect(() => {
    if (composing) editorBox.current?.scrollIntoView?.({ block: "nearest" });
  }, [composing]);

  function openEditor() {
    onReveal?.();
    if (composing) {
      textarea.current?.focus();
      editorBox.current?.scrollIntoView?.({ block: "nearest" });
    } else {
      create.reset();
      setComposing(true);
    }
  }
  useShortcuts(
    mayComment ? [{ key: COMPOSE_KEY, description: "comments.shortcut", handler: openEditor }] : [],
  );

  // A set location (point in the image, selected lines) opens the editor and moves focus into it; a new location
  // replaces the old one, the text in progress stays.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new location opens or focuses the editor
  useEffect(() => {
    if (!place) return;
    if (composing) textarea.current?.focus();
    else {
      create.reset();
      setComposing(true);
    }
  }, [place]);
  // If the location goes away without the panel withdrawing it (the version changed), the editor belonging to it closes too.
  const hadPlace = useRef(false);
  useEffect(() => {
    if (hadPlace.current && !place) setComposing(false);
    hadPlace.current = !!place;
  }, [place]);
  const closeEditor = () => {
    setComposing(false);
    pins?.place(null);
  };

  const threads = buildThreads(comments.data ?? []);
  // The jump to a thread (`target`), once per target and in the same render: if it belongs to another version, the panel
  // shows all; if it is resolved, the list expands. Afterwards the toggles belong to the person again.
  const [jumped, setJumped] = useState<string>();
  const targetThread = threads.find((thread) => thread.root.id === target);
  if (target && targetThread && jumped !== target) {
    setJumped(target);
    if (targetThread.root.version !== shown.number) setAllVersions(true);
    if (targetThread.root.state === "resolved") setShowResolved(true);
  }
  const visible: Thread[] = allVersions
    ? threads
    : threads.filter((thread) => thread.root.version === shown.number);
  const open = visible.filter((thread) => thread.root.state !== "resolved");
  const resolved = visible.filter((thread) => thread.root.state === "resolved");
  const entries = timeline(
    open,
    (statusChanges ?? []).filter((change) => allVersions || change.version === shown.number),
  );
  const openElsewhere = threads.filter(
    (thread) => thread.root.state !== "resolved" && thread.root.version !== shown.number,
  ).length;
  // If a thread with an open editor moves into the collapsed "resolved" list (resolved while someone is writing here),
  // the list expands in the same render: the text does not disappear from view. Only when moving in; afterwards the
  // toggle belongs to the person again, even while the editor is open (the draft then stays in the store).
  const resolvedKey = resolved.map((thread) => thread.root.id).join(" ");
  const [seenResolved, setSeenResolved] = useState(resolvedKey);
  if (resolvedKey !== seenResolved) {
    setSeenResolved(resolvedKey);
    const before = new Set(seenResolved.split(" "));
    const movedIn = resolved.filter((thread) => !before.has(thread.root.id));
    if (movedIn.some((thread) => holdsDraft(drafts, thread))) setShowResolved(true);
  }
  // A click on the marker of a resolved thread expands the list so the thread is there when focus arrives.
  const selection = usePins()?.selected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new selection expands; afterwards the toggle belongs to the person again
  useEffect(() => {
    if (selection && resolved.some((thread) => thread.root.id === selection.id)) {
      setShowResolved(true);
    }
  }, [selection]);
  // Resolved, reopened or deleted: the element that had focus is gone; focus goes to the editor button or, while a new
  // comment is being written (then the button does not exist), into its text field.
  const focusCompose = () => (composeButton.current ?? textarea.current)?.focus();

  const renderThread = (thread: Thread) => (
    <CommentThread
      key={thread.root.id}
      asset={asset}
      thread={thread}
      versions={versions}
      shown={shown.number}
      me={me}
      targeted={thread.root.id === target}
      onMoved={focusCompose}
    />
  );

  return (
    <Panel title={t("comments.title")} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {mayComment && !composing && (
          <Button
            ref={composeButton}
            type="button"
            aria-keyshortcuts={COMPOSE_KEY}
            onClick={openEditor}
          >
            <MessageSquarePlusIcon />
            {t("comments.write")}
            {/* `aria-keyshortcuts` announces the key; in the name it would only get in the way. */}
            <kbd
              aria-hidden
              className="ml-1 hidden rounded border bg-secondary px-1 font-mono text-muted-foreground text-xs lg:inline"
            >
              {COMPOSE_KEY}
            </kbd>
          </Button>
        )}
        <label className="ml-auto flex min-h-8 items-center gap-2 text-sm max-lg:min-h-11">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={allVersions}
            onChange={(event) => setAllVersions(event.target.checked)}
          />
          {t("comments.allVersions")}
        </label>
      </div>
      {mayComment && composing && (
        <PhoneSheet ref={editorBox} label={t("comments.newLabel")}>
          <CommentEditor
            label={t("comments.newLabel")}
            project={asset.projectSlug}
            hint={
              place
                ? t("comments.forVersionAt", {
                    number: shown.number,
                    place: anchorWhere(t, place, i18n.resolvedLanguage),
                  })
                : t("comments.forVersion", { number: shown.number })
            }
            submitLabel={t("comments.submit")}
            pending={create.isPending}
            error={create.error}
            textareaRef={textarea}
            onSubmit={(body) =>
              create.mutate(
                { body, version: shown.number, anchor: place ?? undefined },
                { onSuccess: closeEditor },
              )
            }
            onCancel={closeEditor}
          />
        </PhoneSheet>
      )}
      {comments.isPending ? (
        <LoadingState rows={2} rowClassName="h-12" />
      ) : hardError(comments) ? (
        <ErrorState error={comments.error} onRetry={() => comments.refetch()} />
      ) : (
        <>
          {visible.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("comments.empty", {
                number: shown.number,
                context: allVersions ? "all" : undefined,
              })}
            </p>
          )}
          {!allVersions && openElsewhere > 0 && (
            <p className="text-muted-foreground text-sm">
              {t("comments.elsewhere", { count: openElsewhere })}
            </p>
          )}
          {entries.length > 0 && (
            <ul className="grid gap-3" aria-label={t("comments.timeline")}>
              {entries.map((entry) =>
                entry.kind === "thread" ? (
                  renderThread(entry.thread)
                ) : (
                  <StatusEntry
                    key={entry.change.id}
                    asset={asset}
                    change={entry.change}
                    shown={shown.number}
                    showVersion={allVersions}
                  />
                ),
              )}
            </ul>
          )}
          {resolved.length > 0 && (
            <div className="grid gap-3">
              <button
                type="button"
                // A 44 px target on phones (ADR 0015), like every button.
                className="flex w-fit items-center gap-1 rounded-md py-1 text-sm hover:underline max-lg:min-h-11"
                aria-expanded={showResolved}
                aria-controls={resolvedId}
                onClick={() => setShowResolved(!showResolved)}
              >
                {showResolved ? (
                  <ChevronDownIcon className="size-4" aria-hidden />
                ) : (
                  <ChevronRightIcon className="size-4" aria-hidden />
                )}
                {t("comments.resolved", { count: resolved.length })}
              </button>
              <ul id={resolvedId} hidden={!showResolved} className="grid gap-3">
                {showResolved && resolved.map(renderThread)}
              </ul>
            </div>
          )}
        </>
      )}
      <p className="hidden text-muted-foreground text-xs lg:block">
        <kbd className="rounded border bg-secondary px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
    </Panel>
  );
}
