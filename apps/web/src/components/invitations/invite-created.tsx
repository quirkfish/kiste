import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { useFocusOnMount } from "@/lib/hooks";
import { linkWarnings } from "@/lib/links";

/** Ein neuer Konto-Link mit seinem Klartext; er lebt nur im Zustand des Dialogs, nie im Cache. */
export type CreatedLink = { url: string; expiresAt: string };

/**
 * Einmalige Anzeige eines Konto-Links (Einladung oder Passwort-Reset, F-71, ADR 0017) nach dem Muster von `TokenCreated`:
 * der Link zum Kopieren, „nur einmal sichtbar“, die Gültigkeit und die Warnung aus `linkWarnings`, wenn er sich nicht zum
 * Weitergeben eignet. Maßgeblich ist der Link aus der Antwort des Servers. Die Adresse scrollt in ihrem Kasten seitlich,
 * statt die Seite zu verbreitern. Der Fokus geht auf die Überschrift, damit der Screenreader sie vorliest; `notes` sind
 * weitere Hinweise (etwa beim Reset-Link).
 */
export function LinkCreated({
  title,
  description,
  link,
  notes,
  onDone,
}: {
  title: string;
  description: string;
  link: CreatedLink;
  notes?: ReactNode;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLDivElement>(null);
  useFocusOnMount(true, heading);
  const warning = linkWarnings(link.url);

  return (
    <>
      <div ref={heading} tabIndex={-1} className="outline-none">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-sm">{t("invitations.created.link")}</h3>
          <CopyButton text={link.url} label={t("invitations.created.copy")} />
        </div>
        <code className="block overflow-x-auto whitespace-nowrap rounded-md bg-secondary p-3 font-mono text-sm select-all">
          {link.url}
        </code>
        <p className="text-muted-foreground text-xs">
          {t("invitations.created.once", {
            date: formatDateTime(link.expiresAt, i18n.resolvedLanguage),
          })}
        </p>
      </div>
      {warning && (
        <p
          role="note"
          className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive text-sm"
        >
          {t(`invitations.warning.${warning}`)}
        </p>
      )}
      {notes}
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {t("invitations.created.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
