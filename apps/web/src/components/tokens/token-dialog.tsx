import type { Agent } from "@quirkfish/kiste-api";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { TokenCreated } from "./token-created";
import { type CreatedToken, TokenForm } from "./token-form";

/**
 * Dialog content: first the form, after creation the one-time display. The token lives in state only here. A Radix
 * dialog's content is unmounted on close, which removes the token: there is no way back to it, neither on the page nor
 * in a cache (the query and mutation caches never get it) nor in browser storage.
 */
function TokenDialogBody({
  agent,
  onShown,
  onPendingChange,
  onClose,
}: {
  agent?: Pick<Agent, "id" | "name">;
  onShown: () => void;
  onPendingChange: (pending: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [created, setCreated] = useState<CreatedToken>();

  if (created) {
    return <TokenCreated token={created.token} name={created.apiToken.name} onDone={onClose} />;
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {agent ? t("tokens.dialog.titleAgent", { name: agent.name }) : t("tokens.dialog.title")}
        </DialogTitle>
        <DialogDescription>
          {agent ? t("tokens.dialog.descriptionAgent") : t("tokens.dialog.description")}
        </DialogDescription>
      </DialogHeader>
      <TokenForm
        agent={agent}
        onPendingChange={onPendingChange}
        onCreated={(next) => {
          setCreated(next);
          onShown();
        }}
      />
    </>
  );
}

/**
 * Dialog for creating an API token, for the signed-in person or (with `agent`) for an agent; `children` is the trigger.
 * After creation it shows the token once; while it is visible, a click outside does not close the dialog (Esc and
 * "Done" do): the token could not be retrieved again. While the request is running nothing closes the dialog (Esc,
 * click outside, Cancel): closing it would also lose the response with the token without anyone ever seeing it.
 */
export function TokenDialog({
  agent,
  children,
}: {
  agent?: Pick<Agent, "id" | "name">;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Only a flag for whether the token is visible; `TokenDialogBody` holds the token itself.
  const [shown, setShown] = useState(false);
  // The create request is running; the form reports this.
  const [pending, setPending] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setShown(false);
          setPending(false);
        }
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        className={shown ? "sm:max-w-2xl" : undefined}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (shown || pending) event.preventDefault();
        }}
      >
        <TokenDialogBody
          agent={agent}
          onShown={() => setShown(true)}
          onPendingChange={setPending}
          onClose={() => setOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
