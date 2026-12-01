import { useTranslation } from "react-i18next";
import type { UrlWarning } from "@/lib/guest-links";

/**
 * The warnings about a guest link's address, one note each (`role="note"`), not an error. `texts` is the text namespace:
 * before creation based on the page address (`guestLinks.precheck`), afterwards based on the link (`guestLinks.warning`).
 */
export function GuestLinkWarnings({
  warnings,
  texts,
}: {
  warnings: readonly UrlWarning[];
  texts: "guestLinks.precheck" | "guestLinks.warning";
}) {
  const { t } = useTranslation();
  if (warnings.length === 0) return null;
  return (
    <div className="grid gap-2">
      {warnings.map((warning) => (
        <p
          key={warning}
          role="note"
          className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-destructive text-sm"
        >
          {t(`${texts}.${warning}`)}
        </p>
      ))}
    </div>
  );
}
