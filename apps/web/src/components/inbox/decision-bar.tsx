import type { Asset, Version } from "@kiste/api";
import { CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShortcuts } from "@/components/shortcuts";
import { RejectDialogContent } from "@/components/status/reject-dialog";
import { StatusError } from "@/components/status/status-error";
import { useSetStatus } from "@/components/status/use-status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { useCan } from "@/lib/can";
import { statusTargets } from "@/lib/status";

/** Die Knöpfe der Leiste: am Rechner 40 px mit Symbol und Text in einer Zeile, am Handy 56 px mit dem Symbol darüber. */
const BAR_BUTTON =
  "h-10 px-4 max-lg:h-14 max-lg:flex-col max-lg:gap-1 max-lg:rounded-xl max-lg:px-2 max-lg:text-[12.5px] max-lg:font-semibold max-lg:[&_svg]:size-5";

/** Die Taste im Knopf, nur am Rechner; `aria-keyshortcuts` sagt sie an, im Namen der Schaltfläche stünde sie im Weg. */
function Kbd({ children, inverse }: { children: ReactNode; inverse?: boolean }) {
  return (
    <kbd
      aria-hidden
      className={
        inverse
          ? "ml-1 hidden rounded border border-primary-foreground/40 px-1 font-mono text-xs lg:inline"
          : "ml-1 hidden rounded border bg-secondary px-1 font-mono text-muted-foreground text-xs lg:inline"
      }
    >
      {children}
    </kbd>
  );
}

/**
 * Die Entscheidungsleiste unten bei „Wartet auf dich“: **Verwerfen** (`x`, fragt nach einem Grund), **Kommentieren** (`c`)
 * und **Freigeben** (`f`) für die Version des Eintrags. Freigeben und Verwerfen gibt es nur mit `write` im Projekt
 * (`statusTargets`); `AssetEntry` hängt die Leiste nur mit `comment` ein. Ohne Entscheidung heißt sie „Kommentar zu
 * Version N“, ohne den Hinweis zu Freigeben und Verwerfen, und am Handy ist der eine Knopf so breit wie die Leiste.
 * Freigeben und Verwerfen setzen den Status wie auf der Detailseite; danach verlässt der Eintrag die Liste, und die Ansicht springt zum nächsten (`InboxPage`). `onDecided` meldet den neuen
 * Status als Satz für die Ansage (die Leiste selbst verschwindet mit dem Eintrag, ihre eigene Ansage ginge verloren).
 * Am Handy (unter `lg`) sind es drei gleich breite Knöpfe von 56 px mit dem Symbol über der Beschriftung, bis an den unteren
 * Rand gepolstert (`env(safe-area-inset-bottom)`); der Satz darüber nennt, über welche Version sie entscheiden.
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
  const targets = statusTargets(version.status, useCan(asset.projectSlug, "write"));
  // Solange der Wechsel läuft (die Liste lädt noch), bleiben die Knöpfe: Sonst verschwände „Freigeben“, sobald das Asset
  // „freigegeben“ meldet, noch vor dem Sprung zum nächsten Eintrag.
  const canApprove = setStatus.isPending || targets.includes("approved");
  const canReject = setStatus.isPending || targets.includes("rejected");
  const decides = canApprove || canReject;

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
      <fieldset className="@container flex min-w-0 flex-none flex-wrap items-center gap-x-3 gap-y-2 border-t bg-card px-6 py-3 max-lg:px-4 max-lg:pt-2.5 max-lg:pb-[max(0.875rem,env(safe-area-inset-bottom))]">
        <legend className="sr-only">{t("inbox.decision.region")}</legend>
        {/* Quer gehalten bleibt kaum Höhe: Dort entfällt der Satz, die Knöpfe zählen. */}
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full bg-signal [@media(max-height:30rem)]:hidden"
        />
        <p className="min-w-32 flex-1 text-[13.5px] max-lg:text-xs [@media(max-height:30rem)]:hidden">
          <b>
            {t(decides ? "inbox.decision.title" : "inbox.decision.commentTitle", {
              number: version.number,
            })}
          </b>
          {decides && (
            <>
              {" "}
              <span className="hidden text-muted-foreground @4xl:inline">
                · {t("inbox.decision.hint")}
              </span>
            </>
          )}
        </p>
        <div className="ml-auto flex flex-wrap gap-2 max-lg:w-full max-lg:flex-nowrap max-lg:[&>*]:flex-1">
          {canReject && (
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className={BAR_BUTTON}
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
            className={BAR_BUTTON}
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
              className={BAR_BUTTON}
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
          <StatusError error={rejecting ? null : setStatus.error} />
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
