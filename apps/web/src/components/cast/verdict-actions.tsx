import { CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { passInput, pendingVerdict, useVerdicts, type Verdicts } from "@/components/cast/verdicts";
import { CommentEditor } from "@/components/comments/comment-editor";
import { useCreateComment } from "@/components/comments/use-comments";
import { useHeldActions } from "@/components/sets/held";
import { NoneDialog } from "@/components/sets/none-dialog";
import { RejectDialogContent } from "@/components/status/reject-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { firstClickOnly } from "@/lib/candidates";
import type { CastEntry } from "@/lib/cast";
import { type HeldAction, heldLabel } from "@/lib/held-actions";

/**
 * „Kommentieren“: der Editor der Kommentare für die aktuelle Version in einem Dialog. Nach dem Absenden lädt die Besetzung
 * neu (`refreshAfterComment`): Ein offener Wurzelthread eines Menschen macht die Version zu einer beurteilten (ADR 0025).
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
                // Die Besetzung lädt danach neu (`refreshAfterComment` in `useCreateComment`).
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
 * Die Urteile an einer Zeile der Besetzung (ADR 0025, Abschnitt 3): **Passt**, **Keiner passt …** (mit Lauf der `NoneDialog`,
 * ohne Lauf Verwerfen der angezeigten Version mit Begründung) ab Bearbeiter (`mayWrite`), **Kommentieren** ab Kommentator
 * (`mayComment`). Was die Urteile schicken, steht in `verdicts.ts`; „Nehmen“ steht an den Kandidaten (`CandidateStrip`).
 * Passt zählt nur den ersten Klick: In „Neu“ verschwindet die Zeile sofort, und der zweite Klick eines Doppelklicks träfe
 * die nachrückende. `verdicts` und `onCommented` kommen von der Liste (sie hält beim ersten Urteil den Zustand in der
 * Adresse fest); ohne sie urteilt die Zeile mit eigenen.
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
  /** Slug des Projekts (für die @-Vorschläge im Kommentar). */
  project: string;
  mayWrite: boolean;
  mayComment: boolean;
  verdicts?: Verdicts;
  onCommented?: () => void;
}) {
  const { t } = useTranslation();
  const own = useVerdicts();
  const verdicts = given ?? own;
  const [dialog, setDialog] = useState<"none" | "comment" | undefined>();
  // Wo die Zeile stehen bleibt (aufgeklappt, gemeldete Korrektur), zeigt sie das wartende Urteil: Ein zweiter Klick ist dann
  // bewusst ein Umentscheiden (es ersetzt das wartende), kein Versehen.
  const pending = pendingVerdict(useHeldActions(), entry.assetId);
  const version = entry.currentVersion;
  if (version === null || (!mayWrite && !mayComment)) return null;

  return (
    // `relative`: Die Legende ist `sr-only` (absolut) und soll nicht am Rand der Seite landen.
    <fieldset className="relative flex min-w-0 flex-wrap items-center gap-1.5">
      <legend className="sr-only">{t("cast.verdict.label", { name: entry.name })}</legend>
      {pending && (
        <span data-slot="held-verdict" className="text-muted-foreground text-xs">
          {t("cast.verdict.held", { verdict: heldLabel(t, pending) })}
        </span>
      )}
      {mayWrite && passInput(entry, "") && (
        <Button size="sm" onClick={firstClickOnly(() => verdicts.pass(entry))}>
          <CheckIcon />
          {t("cast.verdict.pass")}
        </Button>
      )}
      {mayWrite && (
        <Button variant="outline" size="sm" onClick={() => setDialog("none")}>
          <XIcon />
          {t("cast.verdict.none")}
        </Button>
      )}
      {mayComment && (
        <Button variant="outline" size="sm" onClick={() => setDialog("comment")}>
          <MessageSquareIcon />
          {t("cast.verdict.comment")}
        </Button>
      )}
      <VerdictDialogs
        entry={entry}
        project={project}
        dialog={dialog}
        onDialogChange={setDialog}
        verdicts={verdicts}
        mayComment={mayComment}
        onJudged={(judged) => judged === "comment" && onCommented?.()}
      />
    </fieldset>
  );
}

/**
 * Die Dialoge der Urteile, die nach etwas fragen: **Keiner passt** (mit Lauf der `NoneDialog`, ohne Lauf Verwerfen der
 * angezeigten Version mit Begründung) und **Kommentieren** (nur mit `mayComment`). Die Zeile und der Durchgang öffnen sie
 * (`dialog`); `onJudged` meldet das abgegebene Urteil (die zurückgehaltene Aktion bzw. `comment`).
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
            // Erst urteilen, dann melden: `onJudged?.(…)` wertete ohne Empfänger das Argument gar nicht aus.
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
