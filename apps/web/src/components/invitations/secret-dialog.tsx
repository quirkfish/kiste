import { type ReactNode, useState } from "react";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";

/** What the content reports to the dialog: the secret is visible, the request is running; and how it closes the dialog. */
export type SecretGuard = {
  onShown: () => void;
  onPendingChange: (pending: boolean) => void;
  close: () => void;
};

/**
 * Dialog for a form whose response carries a one-time secret (invitation and reset links), modelled on `TokenDialog`.
 * While the secret is visible, a click outside does not close it (Esc and "Done" do): it could not be retrieved again.
 * While the request runs nothing closes it: the response would be lost along with the dialog without anyone seeing it.
 * A Radix dialog's content unmounts on close; if it holds the secret only in its state, the secret is gone afterwards.
 * `trigger` is the trigger (without it the caller controls `open`).
 */
export function SecretDialog({
  open,
  onOpenChange,
  trigger,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactNode;
  children: (guard: SecretGuard) => ReactNode;
}) {
  // Flags only; the content holds the secret itself.
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pending) return;
        if (next) {
          setShown(false);
          setPending(false);
        }
        onOpenChange(next);
      }}
    >
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent
        className={shown ? "sm:max-w-xl" : undefined}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (shown || pending) event.preventDefault();
        }}
      >
        {children({
          onShown: () => setShown(true),
          onPendingChange: setPending,
          close: () => onOpenChange(false),
        })}
      </DialogContent>
    </Dialog>
  );
}
