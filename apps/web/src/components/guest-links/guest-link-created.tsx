import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { urlWarnings } from "@/lib/guest-links";
import { useFocusOnMount } from "@/lib/hooks";
import { GuestLinkWarnings } from "./guest-link-warnings";

/** Ein neuer Gast-Link mit seinem Klartext; er lebt nur im Zustand des Dialogs, nie im Cache. */
export type CreatedGuestLink = { url: string; version: number; expiresAt: string };

/**
 * Einmalige Anzeige eines Gast-Links (F-76, ADR 0019) nach dem Muster von `TokenCreated`: der Link zum Kopieren, „nur
 * einmal sichtbar“, was tun, wenn er verloren geht, und die Warnungen nach der Adresse, die der Server geliefert hat
 * (`KISTE_PUBLIC_URL`). Der lange Link bricht in seinem Kasten um, statt die Seite zu verbreitern. Der Fokus geht auf die
 * Überschrift, damit der Screenreader sie vorliest.
 */
export function GuestLinkCreated({ link, onDone }: { link: CreatedGuestLink; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLDivElement>(null);
  useFocusOnMount(true, heading);

  return (
    <>
      <div ref={heading} tabIndex={-1} className="outline-none">
        <DialogHeader>
          <DialogTitle>{t("guestLinks.created.title")}</DialogTitle>
          <DialogDescription>
            {t("guestLinks.created.description", {
              number: link.version,
              date: formatDateTime(link.expiresAt, i18n.resolvedLanguage),
            })}
          </DialogDescription>
        </DialogHeader>
      </div>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-sm">{t("guestLinks.created.link")}</h3>
          <CopyButton text={link.url} label={t("guestLinks.created.copy")} />
        </div>
        <code className="block break-all rounded-md bg-secondary p-3 font-mono text-sm select-all">
          {link.url}
        </code>
        <p className="text-muted-foreground text-xs">{t("guestLinks.created.once")}</p>
      </div>
      <GuestLinkWarnings warnings={urlWarnings(link.url)} texts="guestLinks.warning" />
      <p className="text-muted-foreground text-sm">{t("guestLinks.created.lost")}</p>
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {t("guestLinks.created.done")}
        </Button>
      </DialogFooter>
    </>
  );
}
