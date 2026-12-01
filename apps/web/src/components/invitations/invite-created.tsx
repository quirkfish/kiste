import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDateTime } from "@/lib/format";
import { useFocusOnMount } from "@/lib/hooks";
import { linkWarnings } from "@/lib/links";

/** A new account link with its plain text; it lives only in the dialog's state, never in the cache. */
export type CreatedLink = { url: string; expiresAt: string };

/**
 * One-time display of an account link (invitation or password reset, F-71, ADR 0017), modelled on `TokenCreated`: the
 * link to copy, "visible only once", the validity and the warning from `linkWarnings` if it is not suitable for
 * sharing. The link from the server's response is authoritative. The address scrolls sideways inside its box instead of
 * widening the page. Focus goes to the heading so screen readers read it out; `notes` are additional hints (e.g. for the
 * reset link).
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
