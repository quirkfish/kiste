import type { Asset, User, Version } from "@kiste/api";
import { MessageSquareIcon } from "lucide-react";
import { type RefObject, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CommentEditor } from "@/components/comments/comment-editor";
import { CommentThread } from "@/components/comments/comment-thread";
import { CommentDraftsProvider } from "@/components/comments/drafts";
import { useCreateComment } from "@/components/comments/use-comments";
import { PhoneSheet } from "@/components/phone-sheet";
import { Button } from "@/components/ui/button";
import type { Thread } from "@/lib/comments";

/**
 * Die Karte „Dein Feedback“: die Threads, die zum Eintrag gehören (`threads`, siehe `feedbackThreads`), mit denselben
 * Antworten, „Erledigen“ und „Wieder öffnen“ wie im Kommentar-Panel des Assets, und der Editor für einen neuen Kommentar zur
 * angezeigten Version (`composing`; geöffnet von der Entscheidungsleiste, der Taste `c` oder dem Knopf „Nachfassen“). Ein
 * Kommentar an der Version, die dein Feedback als erledigt meldet, legt den Ball zum Agenten: Der Eintrag verlässt dann
 * „Wartet auf dich“ (ADR 0021).
 */
export function FeedbackCard({
  asset,
  versions,
  shown,
  me,
  threads,
  composing,
  textareaRef,
  onCompose,
  onClose,
  onSent,
}: {
  asset: Asset;
  versions: readonly Version[];
  shown: Version;
  me: User | null | undefined;
  threads: readonly Thread[];
  composing: boolean;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Zeigt „Nachfassen“ und öffnet damit den Editor (bei „Wartet auf Agenten“, wo es keine Entscheidungsleiste gibt). */
  onCompose?: () => void;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const create = useCreateComment(asset.id);
  const card = useRef<HTMLElement>(null);
  const editorBox = useRef<HTMLFieldSetElement>(null);

  // Der Editor liegt unter den Threads: Er soll ins Bild kommen, wenn er aufgeht.
  useEffect(() => {
    if (composing) editorBox.current?.scrollIntoView?.({ block: "nearest" });
  }, [composing]);

  // `mutateAsync`: Nach dem Absenden frischt die Liste auf, und der Eintrag kann aus ihr verschwinden; Rückrufe von
  // `mutate` kämen dann nicht mehr an.
  async function send(body: string) {
    try {
      await create.mutateAsync({ body, version: shown.number });
      onSent();
    } catch {
      // Der Fehler steht im Formular (`create.error`), der Text bleibt.
    }
  }

  if (threads.length === 0 && !composing && !onCompose) return null;
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-labelledby={id}
      className="grid min-w-0 content-start gap-2.5 rounded-xl border px-4 py-3.5 outline-none"
    >
      <div className="flex items-center gap-2">
        <MessageSquareIcon className="size-4" aria-hidden />
        <h3 id={id} className="font-bold text-sm">
          {threads.length > 0
            ? t("inbox.feedback.title", { count: threads.length })
            : t("inbox.feedback.newTitle")}
        </h3>
      </div>
      <CommentDraftsProvider>
        {threads.length > 0 && (
          <ul className="grid gap-2.5">
            {threads.map((thread) => (
              <CommentThread
                key={thread.root.id}
                asset={asset}
                thread={thread}
                versions={versions}
                shown={shown.number}
                me={me}
                // Erledigt, geöffnet oder gelöscht: Was den Fokus hatte, ist weg; die Karte nimmt ihn.
                onMoved={() => card.current?.focus()}
              />
            ))}
          </ul>
        )}
        {composing && (
          <PhoneSheet ref={editorBox} label={t("comments.newLabel")}>
            <CommentEditor
              label={t("comments.newLabel")}
              project={asset.projectSlug}
              hint={t("comments.forVersion", { number: shown.number })}
              submitLabel={t("comments.submit")}
              pending={create.isPending}
              error={create.error}
              textareaRef={textareaRef}
              onSubmit={(body) => void send(body)}
              onCancel={onClose}
            />
          </PhoneSheet>
        )}
      </CommentDraftsProvider>
      {onCompose && !composing && (
        <Button
          type="button"
          variant="outline"
          className="w-fit"
          aria-keyshortcuts="c"
          // Schließt der Editor, kommt der Fokus hierher zurück (`AssetEntry`).
          data-inbox-compose
          onClick={onCompose}
        >
          <MessageSquareIcon />
          {t("inbox.followUp")}
          <kbd
            aria-hidden
            className="ml-1 hidden rounded border bg-secondary px-1 font-mono text-muted-foreground text-xs lg:inline"
          >
            c
          </kbd>
        </Button>
      )}
    </section>
  );
}
