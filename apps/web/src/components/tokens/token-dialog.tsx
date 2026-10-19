import type { Agent } from "@kiste/api";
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
 * Inhalt des Dialogs: erst das Formular, nach dem Anlegen die einmalige Anzeige. Das Token steht allein hier im Zustand.
 * Der Inhalt eines Radix-Dialogs wird beim Schließen abgebaut, damit ist das Token weg: Es gibt keinen Weg zurück zu
 * ihm, weder in der Seite noch im Cache (Query- und Mutation-Cache bekommen es nie) noch im Speicher des Browsers.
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
 * Dialog zum Anlegen eines API-Tokens, für die angemeldete Person oder (mit `agent`) für einen Agenten; `children` ist
 * der Auslöser. Nach dem Anlegen zeigt er das Token einmalig; solange es zu sehen ist, schließt ein Klick neben den Dialog ihn
 * nicht (Esc und „Fertig“ schon): Das Token ließe sich nicht zurückholen. Solange die Anfrage läuft, schließt gar nichts
 * den Dialog (Esc, Klick daneben, Abbrechen): Mit dem Dialog wäre auch die Antwort mit dem Token verloren, ohne dass
 * jemand es je gesehen hätte.
 */
export function TokenDialog({
  agent,
  children,
}: {
  agent?: Pick<Agent, "id" | "name">;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Nur ein Merker, ob das Token zu sehen ist; das Token selbst hält `TokenDialogBody`.
  const [shown, setShown] = useState(false);
  // Die Anfrage zum Anlegen läuft; das meldet das Formular.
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
