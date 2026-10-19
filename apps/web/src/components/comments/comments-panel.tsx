import type { Asset, Version } from "@kiste/api";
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
import { useShortcuts } from "@/components/shortcuts";
import { ErrorState, LoadingState } from "@/components/states";
import { StatusEntry } from "@/components/status/status-entry";
import { Button } from "@/components/ui/button";
import { buildThreads, type Thread } from "@/lib/comments";
import { hardError } from "@/lib/errors";
import { useFocusReturn } from "@/lib/hooks";
import { timeline } from "@/lib/status";

/** Taste, die den Editor öffnet. */
const COMPOSE_KEY = "c";

/**
 * Kommentare zum Asset (F-50, F-51): die Threads der angezeigten Version, mit dem Umschalter „Alle Versionen“ die
 * aller Versionen; erledigte Threads sind eingeklappt. Hier entsteht auch ein neuer Kommentar zur angezeigten
 * Version, per Schaltfläche oder mit `c`. Antworten, Ändern, Löschen, Erledigen und Wiederöffnen stehen an den
 * Threads. Statuswechsel mit Begründung stehen als eigene, nur lesbare Einträge zwischen den offenen Threads, nach Zeit
 * geordnet; Kommentare sind sie nicht.
 */
export function CommentsPanel(props: {
  asset: Asset;
  versions: readonly Version[];
  /** Die angezeigte Version. */
  shown: Version;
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
  className,
}: {
  asset: Asset;
  versions: readonly Version[];
  shown: Version;
  className?: string;
}) {
  const { t } = useTranslation();
  const drafts = useCommentDrafts();
  const me = useQuery(meQuery).data;
  const comments = useQuery(commentsQuery(asset.id));
  const statusChanges = useQuery(statusChangesQuery(asset.id)).data;
  const create = useCreateComment(asset.id);
  const [allVersions, setAllVersions] = useState(false);
  const [composing, setComposing] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const resolvedId = useId();
  const composeButton = useRef<HTMLButtonElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const editorBox = useRef<HTMLDivElement>(null);
  useFocusReturn(composing, composeButton);

  // Auf dem Handy liegt das Panel unter dem Viewer: Der Editor soll ins Bild kommen, wenn er aufgeht.
  useEffect(() => {
    if (composing) editorBox.current?.scrollIntoView?.({ block: "nearest" });
  }, [composing]);

  function openEditor() {
    if (composing) {
      textarea.current?.focus();
      editorBox.current?.scrollIntoView?.({ block: "nearest" });
    } else {
      create.reset();
      setComposing(true);
    }
  }
  useShortcuts([{ key: COMPOSE_KEY, description: "comments.shortcut", handler: openEditor }]);

  const threads = buildThreads(comments.data ?? []);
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
  // Wandert ein Thread mit offenem Editor in die eingeklappte Liste „erledigt“ (erledigt, während hier jemand schreibt),
  // klappt sie auf, im selben Rendern: Der Text verschwindet nicht aus dem Blick. Nur beim Hineinwandern; danach gehört
  // der Umschalter wieder der Person, auch solange der Editor offen ist (der Entwurf bleibt dann im Speicher).
  const resolvedKey = resolved.map((thread) => thread.root.id).join(" ");
  const [seenResolved, setSeenResolved] = useState(resolvedKey);
  if (resolvedKey !== seenResolved) {
    setSeenResolved(resolvedKey);
    const before = new Set(seenResolved.split(" "));
    const movedIn = resolved.filter((thread) => !before.has(thread.root.id));
    if (movedIn.some((thread) => holdsDraft(drafts, thread))) setShowResolved(true);
  }
  // Erledigt, geöffnet oder gelöscht: Das Element, das den Fokus hatte, ist weg; er geht zum Editor-Knopf, oder, während
  // ein neuer Kommentar entsteht (dann gibt es den Knopf nicht), in dessen Textfeld.
  const focusCompose = () => (composeButton.current ?? textarea.current)?.focus();

  const renderThread = (thread: Thread) => (
    <CommentThread
      key={thread.root.id}
      asset={asset}
      thread={thread}
      versions={versions}
      shown={shown.number}
      me={me}
      onMoved={focusCompose}
    />
  );

  return (
    <Panel title={t("comments.title")} className={className}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {!composing && (
          <Button
            ref={composeButton}
            type="button"
            aria-keyshortcuts={COMPOSE_KEY}
            onClick={openEditor}
          >
            <MessageSquarePlusIcon />
            {t("comments.write")}
            <kbd className="ml-1 hidden rounded border bg-muted px-1 font-mono text-muted-foreground text-xs md:inline">
              {COMPOSE_KEY}
            </kbd>
          </Button>
        )}
        <label className="ml-auto flex min-h-8 items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={allVersions}
            onChange={(event) => setAllVersions(event.target.checked)}
          />
          {t("comments.allVersions")}
        </label>
      </div>
      {composing && (
        <div ref={editorBox}>
          <CommentEditor
            label={t("comments.newLabel")}
            hint={t("comments.forVersion", { number: shown.number })}
            submitLabel={t("comments.submit")}
            pending={create.isPending}
            error={create.error}
            textareaRef={textarea}
            onSubmit={(body) =>
              create.mutate(
                { body, version: shown.number },
                { onSuccess: () => setComposing(false) },
              )
            }
            onCancel={() => setComposing(false)}
          />
        </div>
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
                className="flex w-fit items-center gap-1 rounded-md py-1 text-sm hover:underline"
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
      <p className="hidden text-muted-foreground text-xs md:block">
        <kbd className="rounded border bg-muted px-1 font-mono">?</kbd> {t("shortcuts.hint")}
      </p>
    </Panel>
  );
}
