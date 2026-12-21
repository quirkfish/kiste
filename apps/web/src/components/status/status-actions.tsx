import type { Asset, Version } from "@quirkfish/kiste-api";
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
/** Shortcut keys: `a` approves, `r` opens the reject dialog. */
const KEYS: Partial<Record<StatusTarget, string>> = { approved: "a", rejected: "r" };

/** If nothing has focus (the button that had it is gone), it is on `body`. */
const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Actions on the shown version's status: "In review", "Approve" and "Reject", except the one that would set the
 * current status. Reject asks for a reason in a dialog (it may stay empty); the others take effect immediately.
 * Shortcuts: `a` approves, `r` opens the dialog. If the status changes and the button that had focus disappears, focus
 * moves to the group (with a visible focus ring), and a screen reader notice announces the new status. An error belongs
 * to the version it was made on: after switching versions (`j`/`k`) it is not shown on the other one.
 * Without write access in the project (editor and up) there are neither buttons nor shortcuts.
 */
export function StatusActions({ asset, version }: { asset: Asset; version: Version }) {
  const { t } = useTranslation();
  const [rejecting, setRejecting] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const group = useRef<HTMLFieldSetElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const setStatus = useSetStatus(asset.id);
  const targets = statusTargets(version.status, useCan(asset.projectSlug, "write"));
  const error = setStatus.variables?.number === version.number ? setStatus.error : null;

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

  // A new attempt starts without the previous one's message; cancelling leaves no message behind.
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

  // If this version's status changed and focus was lost in the process, it moves to the group.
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
        // Reject is opened by the `DialogTrigger` this button carries.
        onClick={target === "rejected" ? undefined : () => change(target)}
      >
        <Icon />
        {t(LABELS[target])}
        {key && (
          // `aria-keyshortcuts` announces the shortcut; the key in the button's name would only get in the way.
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
          className="-m-1 flex min-w-0 flex-wrap items-center gap-2 rounded-lg p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring"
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
        <StatusError error={rejecting ? null : error} />
        {/* No `role="status"`: that is the role of loading indicators, and a finished page should have none. */}
        <p aria-live="polite" aria-atomic="true" className="sr-only">
          {announcement}
        </p>
      </div>
      <RejectDialogContent
        version={version.number}
        pending={setStatus.isPending}
        error={rejecting ? error : null}
        onSubmit={(reason) => change("rejected", reason)}
        onCloseAutoFocus={(event) => {
          // The reject button is gone after the change; then the group takes focus.
          if (!rejectButton.current?.isConnected) {
            event.preventDefault();
            group.current?.focus({ preventScroll: true });
          }
        }}
      />
    </Dialog>
  );
}
