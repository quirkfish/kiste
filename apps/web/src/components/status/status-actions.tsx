import type { Asset, Version } from "@kiste/api";
import { CheckIcon, SendIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShortcuts } from "@/components/shortcuts";
import { RejectDialogContent } from "@/components/status/reject-dialog";
import { StatusError } from "@/components/status/status-error";
import { useSetStatus } from "@/components/status/use-status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { useCan } from "@/lib/can";
import { type StatusTarget, statusTargets } from "@/lib/status";

const ICONS = { review: SendIcon, approved: CheckIcon, rejected: XIcon } as const;
const LABELS = {
  review: "status.actions.review",
  approved: "status.actions.approve",
  rejected: "status.actions.reject",
} as const;
/** Tasten der Kürzel: `a` gibt frei, `r` öffnet den Dialog zum Verwerfen. */
const KEYS: Partial<Record<StatusTarget, string>> = { approved: "a", rejected: "r" };

/** Hat niemand etwas im Fokus (die Schaltfläche, die ihn hatte, ist weg), liegt er auf `body`. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Aktionen am Status der angezeigten Version: „Zur Prüfung“, „Freigeben“ und „Verwerfen“, außer der, die den
 * jetzigen Status setzen würde. Verwerfen fragt in einem Dialog nach einer Begründung (sie darf leer bleiben), die
 * anderen wirken sofort. Kürzel: `a` gibt frei, `r` öffnet den Dialog. Ändert sich der Status und verschwindet dabei
 * die Schaltfläche, die den Fokus hatte, geht er auf die Gruppe, und ein Hinweis für Screenreader sagt den neuen Status an.
 * Ohne Schreibrecht im Projekt (ab Bearbeiter) gibt es weder Knöpfe noch Kürzel.
 */
export function StatusActions({ asset, version }: { asset: Asset; version: Version }) {
  const { t } = useTranslation();
  const [rejecting, setRejecting] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const group = useRef<HTMLFieldSetElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const setStatus = useSetStatus(asset.id);
  const targets = statusTargets(version.status, useCan(asset.projectSlug, "write"));

  function change(status: StatusTarget, reason?: string) {
    if (setStatus.isPending) return;
    setStatus.mutate(
      { number: version.number, status, reason },
      {
        onSuccess: () => {
          setRejecting(false);
          setAnnouncement(
            t("status.changed", { number: version.number, status: t(`assets.status.${status}`) }),
          );
        },
      },
    );
  }

  // Ein neuer Anlauf beginnt ohne die Meldung des vorigen; wer abbricht, lässt keine Meldung zurück.
  const setDialog = (open: boolean) => {
    if (open || !setStatus.isPending) setStatus.reset();
    setRejecting(open);
  };
  const openReject = () => setDialog(true);
  useShortcuts([
    ...(targets.includes("approved")
      ? [{ key: "a", description: "status.shortcutApprove", handler: () => change("approved") }]
      : []),
    ...(targets.includes("rejected")
      ? [{ key: "r", description: "status.shortcutReject", handler: openReject }]
      : []),
  ]);

  // Hat sich der Status dieser Version geändert und ist der Fokus dabei verloren gegangen, geht er auf die Gruppe.
  const last = useRef({ number: version.number, status: version.status });
  useEffect(() => {
    const was = last.current;
    last.current = { number: version.number, status: version.status };
    if (was.number === version.number && was.status !== version.status && focusLost()) {
      group.current?.focus({ preventScroll: true });
    }
  }, [version.number, version.status]);
  if (targets.length === 0) return null;

  const button = (target: StatusTarget) => {
    const Icon = ICONS[target];
    const key = KEYS[target];
    return (
      <Button
        key={target}
        ref={target === "rejected" ? rejectButton : undefined}
        type="button"
        variant={target === "rejected" ? "destructive" : "outline"}
        aria-keyshortcuts={key}
        disabled={setStatus.isPending}
        // Verwerfen öffnet der `DialogTrigger`, den dieser Knopf trägt.
        onClick={target === "rejected" ? undefined : () => change(target)}
      >
        <Icon />
        {t(LABELS[target])}
        {key && (
          // `aria-keyshortcuts` sagt das Kürzel an; die Taste im Namen der Schaltfläche stünde nur im Weg.
          <kbd
            aria-hidden
            className="ml-1 hidden rounded border bg-secondary px-1 font-mono text-muted-foreground text-xs md:inline"
          >
            {key}
          </kbd>
        )}
      </Button>
    );
  };

  return (
    <Dialog open={rejecting} onOpenChange={setDialog}>
      <div className="grid gap-1.5">
        <fieldset
          ref={group}
          tabIndex={-1}
          className="flex min-w-0 flex-wrap items-center gap-2 outline-none"
        >
          <legend className="sr-only">{t("status.group", { number: version.number })}</legend>
          {targets.map((target) =>
            target === "rejected" ? (
              <DialogTrigger key={target} asChild>
                {button(target)}
              </DialogTrigger>
            ) : (
              button(target)
            ),
          )}
        </fieldset>
        <StatusError error={rejecting ? null : setStatus.error} />
        {/* Kein `role="status"`: Das ist die Rolle der Ladeanzeigen, und die Seite soll fertig keine mehr haben. */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </p>
      </div>
      <RejectDialogContent
        version={version.number}
        pending={setStatus.isPending}
        error={rejecting ? setStatus.error : null}
        onSubmit={(reason) => change("rejected", reason)}
        onCloseAutoFocus={(event) => {
          // Der Verwerfen-Knopf ist nach dem Wechsel weg; dann übernimmt die Gruppe den Fokus.
          if (!rejectButton.current?.isConnected) {
            event.preventDefault();
            group.current?.focus({ preventScroll: true });
          }
        }}
      />
    </Dialog>
  );
}
