import { type ReactNode, useState } from "react";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";

/** Was der Inhalt dem Dialog meldet: das Geheimnis ist zu sehen, die Anfrage läuft; und wie er ihn schließt. */
export type SecretGuard = {
  onShown: () => void;
  onPendingChange: (pending: boolean) => void;
  close: () => void;
};

/**
 * Dialog für ein Formular, dessen Antwort ein Geheimnis trägt, das es nur einmal gibt (Einladungs- und Reset-Links), nach
 * dem Muster von `TokenDialog`. Solange das Geheimnis zu sehen ist, schließt ein Klick daneben ihn nicht (Esc und
 * „Fertig“ schon): Es ließe sich nicht zurückholen. Solange die Anfrage läuft, schließt gar nichts ihn: Mit dem Dialog wäre
 * die Antwort verloren, ohne dass jemand sie gesehen hätte. Der Inhalt eines Radix-Dialogs wird beim Schließen abgebaut;
 * hält er das Geheimnis allein in seinem Zustand, ist es danach weg. `trigger` ist der Auslöser (ohne steuert der Aufrufer
 * `open`).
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
  // Nur Merker; das Geheimnis selbst hält der Inhalt.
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
