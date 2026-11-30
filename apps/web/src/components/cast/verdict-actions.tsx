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
 * Die Tasten der Urteile (ADR 0025, Abschnitt 3; ADR 0029): **Passt** und **Keiner passt …** ab Bearbeiter (`mayWrite`),
 * mit `onComment` dazu **Kommentieren**, in einer Gruppe „Urteil über …“. Wo die Zeile stehen bleibt (aufgeklappt,
 * gemeldete Korrektur), steht davor das wartende Urteil: Ein zweiter Klick ist dann bewusst ein Umentscheiden (es ersetzt
 * das wartende), kein Versehen. Passt zählt nur den ersten Klick: In „Neu“ verschwindet die Zeile sofort, und der zweite
 * Klick eines Doppelklicks träfe die nachrückende. `compact` zeigt „Keiner passt“ nur als Zeichen, am Handy auch „Passt“ (Raster); der Name
 * bleibt. Ohne Tasten nichts.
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
    // `relative`: Die Legende ist `sr-only` (absolut) und soll nicht am Rand der Seite landen.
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
 * Die Urteile im aufgeklappten Teil einer Zeile (ADR 0025, Abschnitt 3): **Passt**, **Keiner passt …** (mit Lauf der
 * `NoneDialog`, ohne Lauf Verwerfen der angezeigten Version mit Begründung) ab Bearbeiter (`mayWrite`), **Kommentieren** ab
 * Kommentator (`mayComment`). Was die Urteile schicken, steht in `verdicts.ts`; „Nehmen“ steht an den Kandidaten
 * (`CandidateStrip`). An der Zeile selbst stehen sie in `RowActions` (Kommentieren dort im Menü). `verdicts` und
 * `onCommented` kommen von der Liste (sie hält beim ersten Urteil den Zustand in der Adresse fest); ohne sie urteilt die
 * Zeile mit eigenen.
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
