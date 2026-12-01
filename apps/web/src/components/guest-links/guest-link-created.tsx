import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { urlWarnings } from "@/lib/guest-links";
import { useFocusOnMount } from "@/lib/hooks";
import { GuestLinkWarnings } from "./guest-link-warnings";

/** A new guest link with its plain text; it lives only in the dialog's state, never in the cache. */
export type CreatedGuestLink = { url: string; version: number; expiresAt: string };

/**
 * One-time display of a guest link (F-76, ADR 0019), modelled on `TokenCreated`: the link to copy, "visible only once",
 * what to do if it gets lost, and the warnings based on the address the server returned (`KISTE_PUBLIC_URL`). The long
 * link wraps inside its box instead of widening the page. Focus goes to the heading so screen readers read it out.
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
