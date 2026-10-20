import type { Asset, Version } from "@kiste/api";
import { CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { FormError } from "@/components/form";
import { useShortcuts } from "@/components/shortcuts";
import { RejectDialogContent } from "@/components/status/reject-dialog";
import { useSetStatus } from "@/components/status/use-status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { statusTargets } from "@/lib/status";

/** Die Taste im Knopf, nur am Rechner; `aria-keyshortcuts` sagt sie an, im Namen der Schaltfläche stünde sie im Weg. */
function Kbd({ children, inverse }: { children: ReactNode; inverse?: boolean }) {
  return (
    <kbd
      aria-hidden
      className={
        inverse
          ? "ml-1 hidden rounded border border-primary-foreground/40 px-1 font-mono text-xs lg:inline"
          : "ml-1 hidden rounded border bg-muted px-1 font-mono text-muted-foreground text-xs lg:inline"
      }
    >
      {children}
    </kbd>
  );
}

/**
 * Die Entscheidungsleiste unten bei „Wartet auf dich“: **Verwerfen** (`x`, fragt nach einem Grund), **Kommentieren** (`c`)
 * und **Freigeben** (`f`) für die Version des Eintrags. Freigeben und Verwerfen setzen den Status wie auf der Detailseite;
 * danach verlässt der Eintrag die Liste, und die Ansicht springt zum nächsten (`InboxPage`). `onDecided` meldet den neuen
 * Status als Satz für die Ansage (die Leiste selbst verschwindet mit dem Eintrag, ihre eigene Ansage ginge verloren).
 */
export function DecisionBar({
  asset,
  version,
  onComment,
  onDecided,
}: {
  asset: Asset;
  version: Version;
  onComment: () => void;
  onDecided: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [rejecting, setRejecting] = useState(false);
  const setStatus = useSetStatus(asset.id);
  const targets = statusTargets(version.status);
  // Solange der Wechsel läuft (die Liste lädt noch), bleiben die Knöpfe: Sonst verschwände „Freigeben“, sobald das Asset
  // „freigegeben“ meldet, noch vor dem Sprung zum nächsten Eintrag.
  const canApprove = setStatus.isPending || targets.includes("approved");
  const canReject = setStatus.isPending || targets.includes("rejected");

  // `mutateAsync`: Nach dem Wechsel frischt die Liste auf, und die Leiste verschwindet mit dem Eintrag; Rückrufe von
  // `mutate` kämen dann nicht mehr an.
  async function decide(status: "approved" | "rejected", reason?: string) {
    if (setStatus.isPending) return;
    try {
      await setStatus.mutateAsync({ number: version.number, status, reason });
      setRejecting(false);
      onDecided(
        t("inbox.announce.decided", {
          name: asset.name,
          number: version.number,
          status: t(`assets.status.${status}`),
        }),
      );
    } catch {
      // Der Fehler steht in der Leiste bzw. im Dialog (`setStatus.error`).
    }
  }

  // Ein neuer Anlauf beginnt ohne die Meldung des vorigen; wer abbricht, lässt keine Meldung zurück. Solange ein Wechsel
  // läuft, öffnet sich nichts: Sonst entschiede ein zweiter über dieselbe Version.
  const setDialog = (open: boolean) => {
    if (open && setStatus.isPending) return;
    if (open || !setStatus.isPending) setStatus.reset();
    setRejecting(open);
  };
  useShortcuts([
    ...(canApprove
      ? [
          {
            key: "f",
            description: "status.shortcutApprove",
            handler: () => void decide("approved"),
          },
        ]
      : []),
    ...(canReject
      ? [{ key: "x", description: "status.shortcutReject", handler: () => setDialog(true) }]
      : []),
  ]);

  return (
    <Dialog open={rejecting} onOpenChange={setDialog}>
      {/* Container: Der Hinweis erscheint nur, wo neben den Knöpfen Platz für ihn ist; sonst bliebe die Leiste zweizeilig. */}
      <fieldset className="@container flex min-w-0 flex-none flex-wrap items-center gap-x-3 gap-y-2 border-t bg-card px-6 py-3 max-md:px-4">
        <legend className="sr-only">{t("inbox.decision.region")}</legend>
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-signal" />
        <p className="min-w-32 flex-1 text-[13.5px]">
          <b>{t("inbox.decision.title", { number: version.number })}</b>{" "}
          <span className="hidden text-muted-foreground @4xl:inline">
            · {t("inbox.decision.hint")}
          </span>
        </p>
        <div className="ml-auto flex flex-wrap gap-2 max-md:w-full max-md:[&>*]:flex-1">
          {canReject && (
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className="h-10 px-4 max-md:h-11"
                aria-keyshortcuts="x"
                disabled={setStatus.isPending}
              >
                <XIcon />
                {t("status.actions.reject")}
                <Kbd>x</Kbd>
              </Button>
            </DialogTrigger>
          )}
          <Button
            type="button"
            variant="outline"
            className="h-10 px-4 max-md:h-11"
            aria-keyshortcuts="c"
            // Schließt der Editor, kommt der Fokus hierher zurück (`AssetEntry`).
            data-inbox-compose
            onClick={onComment}
          >
            <MessageSquareIcon />
            {t("inbox.decision.comment")}
            <Kbd>c</Kbd>
          </Button>
          {canApprove && (
            <Button
              type="button"
              className="h-10 px-4 max-md:h-11"
              aria-keyshortcuts="f"
              disabled={setStatus.isPending}
              onClick={() => void decide("approved")}
            >
              <CheckIcon />
              {t("status.actions.approve")}
              <Kbd inverse>f</Kbd>
            </Button>
          )}
        </div>
        <div className="basis-full empty:hidden">
          <FormError error={rejecting ? null : setStatus.error} scope="status" />
        </div>
      </fieldset>
      <RejectDialogContent
        version={version.number}
        pending={setStatus.isPending}
        error={rejecting ? setStatus.error : null}
        onSubmit={(reason) => void decide("rejected", reason)}
      />
    </Dialog>
  );
}
