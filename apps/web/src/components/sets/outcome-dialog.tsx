import type { Asset, Candidate } from "@kiste/api";
import type { SetOutcomeKind } from "@kiste/core";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { meQuery } from "@/api";
import { FormError } from "@/components/form";
import { AgentReads, OutcomeForm } from "@/components/sets/outcome-form";
import { useSetOutcome } from "@/components/sets/use-candidates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { readsOutcome } from "@/lib/agent-reads";
import { isConfirmKey, newDraft, outcomeInput } from "@/lib/decision";

/**
 * Die eine Rückfrage im Ablauf (ADR 0014, ADR 0012): vor „Keiner passt“. Sie nennt, was geschieht (wie viele Kandidaten
 * fallen, was der Agent erfährt); Enter bestätigt, denn der Fokus liegt auf der Bestätigung. `rejectCount` ist die Zahl der
 * Kandidaten, die verworfen werden (0: nur die Meldung).
 */
export function NoneConfirm({
  open,
  onOpenChange,
  agent,
  rejectCount,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: string;
  rejectCount: number;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          confirm.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("sets.outcome.none.confirmTitle")}</DialogTitle>
          <DialogDescription>
            {rejectCount > 0
              ? t("sets.outcome.none.confirmReject", { count: rejectCount, agent })
              : t("sets.outcome.none.confirmKeep", { agent })}
          </DialogDescription>
        </DialogHeader>
        <FormError error={error} scope="sets.outcome" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            ref={confirm}
            type="button"
            variant={rejectCount > 0 ? "destructive" : "default"}
            disabled={pending}
            onClick={onConfirm}
          >
            {t("sets.outcome.none.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Inhalt des Dialogs; entsteht beim Öffnen neu, so beginnt jede Entscheidung leer. */
function OutcomeContent({
  set,
  kind,
  agent,
  favorites,
  openCount,
  onDone,
}: {
  set: Asset;
  kind: SetOutcomeKind;
  agent: string;
  favorites: readonly Candidate[];
  openCount: number;
  onDone: (kind: SetOutcomeKind) => void;
}) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const outcome = useSetOutcome(set.id);
  const [draft, setDraft] = useState(() => newDraft(kind));
  const [asking, setAsking] = useState(false);
  const basis = favorites.map((favorite) => favorite.number);

  // `mutateAsync`: Nach dem Auffrischen schließt der Dialog mit der Ansicht; Rückrufe von `mutate` kämen dann nicht mehr an.
  async function send() {
    if (outcome.isPending) return;
    try {
      await outcome.mutateAsync(outcomeInput(kind, draft, openCount));
      setAsking(false);
      onDone(kind);
    } catch {
      // Der Fehler steht im Formular (`outcome.error`).
    }
  }
  // „Keiner passt“ fragt einmal nach; „Neuer Lauf“ lässt sich zurücknehmen und geht gleich ab.
  const submit = () => (kind === "none" ? setAsking(true) : void send());
  const reject = kind === "none" && draft.rejectAll ? openCount : 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t(`sets.outcome.${kind}.title`)}</DialogTitle>
        <DialogDescription>
          {t(`sets.outcome.dialog.${kind}Description`, { agent })}
        </DialogDescription>
      </DialogHeader>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        onKeyDown={(event) => {
          if (!isConfirmKey(event)) return;
          event.preventDefault();
          submit();
        }}
      >
        {kind === "refine" && (
          <p className="text-sm">
            {basis.length > 0
              ? t("sets.outcome.refine.description", {
                  agent,
                  numbers: basis.map((number) => `#${number}`).join(" "),
                })
              : t("sets.outcome.refine.noBasis", { agent })}
          </p>
        )}
        <OutcomeForm
          kind={kind}
          agent={agent}
          value={draft}
          openCount={openCount}
          onChange={setDraft}
        />
        <AgentReads
          agent={agent}
          lines={readsOutcome(me?.handle ?? "you", {
            kind,
            basis,
            reasons: draft.reasons,
            note: draft.note,
          })}
        />
        <FormError error={asking ? null : outcome.error} scope="sets.outcome" />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="submit"
            disabled={outcome.isPending}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            {t(`sets.outcome.${kind}.submit`)}
            <kbd
              aria-hidden
              className="ml-1 hidden rounded border border-primary-foreground/40 px-1 font-mono text-xs md:inline"
            >
              ⌘↵
            </kbd>
          </Button>
        </DialogFooter>
      </form>
      <NoneConfirm
        open={asking}
        onOpenChange={setAsking}
        agent={agent}
        rejectCount={reject}
        pending={outcome.isPending}
        error={asking ? outcome.error : null}
        onConfirm={() => void send()}
      />
    </>
  );
}

/**
 * Der Dialog hinter **Neuer Lauf …** und **Keiner passt …** in der Leiste des Rasters: Gründe, Notiz, bei „Keiner passt“ die
 * vorangekreuzte Wahl „Alle offenen Kandidaten verwerfen“ und die Vorschau dessen, was der Agent liest. Das Absenden
 * hält den Ausgang am Set fest (`PUT …/outcome`); danach ruft `onDone` die Ansicht. `favorites` sind die Basis eines neuen
 * Laufs, `openCount` die Kandidaten ohne Markierung, `agent` der Name dessen, der liest.
 */
export function OutcomeDialog({
  open,
  onOpenChange,
  ...props
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  set: Asset;
  kind: SetOutcomeKind;
  agent: string;
  favorites: readonly Candidate[];
  openCount: number;
  onDone: (kind: SetOutcomeKind) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <OutcomeContent {...props} />
      </DialogContent>
    </Dialog>
  );
}
