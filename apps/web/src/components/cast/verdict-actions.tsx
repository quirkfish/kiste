import { useState } from "react";
import { useTranslation } from "react-i18next";
import { passInput, pendingVerdict, useVerdicts, type Verdicts } from "@/components/cast/verdicts";
import { CommentEditor } from "@/components/comments/comment-editor";
import { useCreateComment } from "@/components/comments/use-comments";
import { useHeldActions } from "@/components/sets/held";
import { NoneDialog } from "@/components/sets/none-dialog";
import { RejectDialogContent } from "@/components/status/reject-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VerdictKey } from "@/components/ui/verdict-key";
import { firstClickOnly } from "@/lib/candidates";
import type { CastEntry } from "@/lib/cast";
import { type HeldAction, heldLabel } from "@/lib/held-actions";
import { cn } from "@/lib/utils";

/**
 * "Comment": the comment editor for the current version in a dialog. After submitting, the cast reloads
 * (`refreshAfterComment`): an open root thread by a human turns the version into a judged one (ADR 0025).
 */
function CommentDialog({
  entry,
  version,
  project,
  open,
  onOpenChange,
  onCommented,
}: {
  entry: CastEntry;
  version: number;
  project: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCommented?: () => void;
}) {
  const { t } = useTranslation();
  const create = useCreateComment(entry.assetId);
  const change = (next: boolean) => {
    if (!next) create.reset();
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t("cast.verdict.commentTitle", { name: entry.name, number: version })}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t("comments.forVersion", { number: version })}
          </DialogDescription>
        </DialogHeader>
        <CommentEditor
          label={t("comments.newLabel")}
          project={project}
          hint={t("comments.forVersion", { number: version })}
          submitLabel={t("comments.submit")}
          pending={create.isPending}
          error={create.error}
          onSubmit={(body) =>
            create.mutate(
              { body, version },
              {
                // The cast reloads afterwards (`refreshAfterComment` in `useCreateComment`).
                onSuccess: () => {
                  change(false);
                  onCommented?.();
                },
              },
            )
          }
          onCancel={() => change(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The verdict buttons (ADR 0025, section 3; ADR 0029): **Fits** and **None fits …** from editor (`mayWrite`), with
 * `onComment` also **Comment**, in a group "Verdict on …". Where the row stays in place (expanded, reported fix), the
 * pending verdict is shown first: a second click is then a deliberate change of mind (it replaces the pending one), not
 * an accident. Fits only counts the first click: in "New" the row disappears at once, and the second click of a
 * double click would hit the next one. `compact` shows "None fits" only as an icon, on phones also "Fits" (grid); the
 * name stays. Without buttons nothing.
 */
export function VerdictKeys({
  entry,
  mayWrite,
  verdicts,
  onNone,
  onComment,
  compact = false,
}: {
  entry: CastEntry;
  mayWrite: boolean;
  verdicts: Verdicts;
  onNone: () => void;
  onComment?: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const pending = pendingVerdict(useHeldActions(), entry.assetId);
  if (entry.currentVersion === null || (!mayWrite && !onComment)) return null;
  const none = t("cast.verdict.none");
  return (
    // `relative`: the legend is `sr-only` (absolute) and must not end up at the edge of the page.
    <fieldset className="relative flex min-w-0 flex-wrap items-center gap-1.5">
      <legend className="sr-only">{t("cast.verdict.label", { name: entry.name })}</legend>
      {pending && (
        <span data-slot="held-verdict" className="text-muted-foreground text-xs">
          {t("cast.verdict.held", { verdict: heldLabel(t, pending) })}
        </span>
      )}
      {mayWrite && passInput(entry, "") && (
        <VerdictKey verdict="pass" size="sm" onClick={firstClickOnly(() => verdicts.pass(entry))}>
          <span className={cn(compact && "max-lg:sr-only")}>{t("cast.verdict.pass")}</span>
        </VerdictKey>
      )}
      {mayWrite && (
        <VerdictKey
          verdict="none"
          size="sm"
          aria-label={compact ? none : undefined}
          title={compact ? none : undefined}
          className={cn(compact && "px-2.5")}
          onClick={onNone}
        >
          {!compact && none}
        </VerdictKey>
      )}
      {onComment && (
        <VerdictKey verdict="comment" size="sm" onClick={onComment}>
          {t("cast.verdict.comment")}
        </VerdictKey>
      )}
    </fieldset>
  );
}

/**
 * The verdicts in the expanded part of a row (ADR 0025, section 3): **Fits**, **None fits …** (with a run the
 * `NoneDialog`, without one rejecting the displayed version with a reason) from editor (`mayWrite`), **Comment** from
 * commenter (`mayComment`). What the verdicts send is in `verdicts.ts`; "Take" sits on the candidates
 * (`CandidateStrip`). On the row itself they are in `RowActions` (Comment there in the menu). `verdicts` and
 * `onCommented` come from the list (it pins the state in the URL on the first verdict); without them the row judges
 * with its own.
 */
export function VerdictActions({
  entry,
  project,
  mayWrite,
  mayComment,
  verdicts: given,
  onCommented,
}: {
  entry: CastEntry;
  /** Slug of the project (for the @ suggestions in the comment). */
  project: string;
  mayWrite: boolean;
  mayComment: boolean;
  verdicts?: Verdicts;
  onCommented?: () => void;
}) {
  const own = useVerdicts();
  const verdicts = given ?? own;
  const [dialog, setDialog] = useState<"none" | "comment" | undefined>();
  if (entry.currentVersion === null || (!mayWrite && !mayComment)) return null;

  return (
    <>
      <VerdictKeys
        entry={entry}
        mayWrite={mayWrite}
        verdicts={verdicts}
        onNone={() => setDialog("none")}
        onComment={mayComment ? () => setDialog("comment") : undefined}
      />
      <VerdictDialogs
        entry={entry}
        project={project}
        dialog={dialog}
        onDialogChange={setDialog}
        verdicts={verdicts}
        mayComment={mayComment}
        onJudged={(judged) => judged === "comment" && onCommented?.()}
      />
    </>
  );
}

/**
 * The verdict dialogs that ask for something: **None fits** (with a run the `NoneDialog`, without one rejecting the
 * displayed version with a reason) and **Comment** (only with `mayComment`). The row and the pass open them
 * (`dialog`); `onJudged` reports the submitted verdict (the held-back action or `comment`).
 */
export function VerdictDialogs({
  entry,
  project,
  dialog,
  onDialogChange,
  verdicts,
  mayComment,
  onJudged,
}: {
  entry: CastEntry;
  project: string;
  dialog: "none" | "comment" | undefined;
  onDialogChange: (dialog: "none" | "comment" | undefined) => void;
  verdicts: Verdicts;
  mayComment: boolean;
  onJudged?: (judged: HeldAction | "comment" | undefined) => void;
}) {
  const { t } = useTranslation();
  const version = entry.currentVersion;
  if (version === null) return null;
  const run = entry.kind === "asset" ? entry.currentRun : null;
  const close = (open: boolean) => !open && onDialogChange(undefined);
  return (
    <>
      {run ? (
        <NoneDialog
          open={dialog === "none"}
          onOpenChange={close}
          agent={entry.creator?.name ?? t("sets.agent")}
          pick={run.pick}
          onSubmit={(input) => {
            onDialogChange(undefined);
            // Judge first, then report: without a receiver `onJudged?.(…)` would not evaluate the argument at all.
            const judged = verdicts.none(entry, input);
            onJudged?.(judged);
          }}
        />
      ) : (
        <Dialog open={dialog === "none"} onOpenChange={close}>
          <RejectDialogContent
            version={version}
            pending={false}
            error={null}
            onSubmit={(reason) => {
              onDialogChange(undefined);
              const judged = verdicts.reject(entry, reason);
              onJudged?.(judged);
            }}
          />
        </Dialog>
      )}
      {mayComment && (
        <CommentDialog
          entry={entry}
          version={version}
          project={project}
          open={dialog === "comment"}
          onOpenChange={close}
          onCommented={() => onJudged?.("comment")}
        />
      )}
    </>
  );
}
