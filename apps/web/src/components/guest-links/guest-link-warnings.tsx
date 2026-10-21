import { useTranslation } from "react-i18next";
import type { UrlWarning } from "@/lib/guest-links";

/**
 * Die Warnungen zur Adresse eines Gast-Links, je eine Notiz (`role="note"`), kein Fehler. `texts` ist der Namensraum der
 * Texte: vor dem Anlegen nach der Adresse der Seite (`guestLinks.precheck`), danach nach dem Link (`guestLinks.warning`).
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
