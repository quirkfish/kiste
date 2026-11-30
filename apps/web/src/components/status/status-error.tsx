import { useTranslation } from "react-i18next";
import { errorText } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { alreadyRejectedOf } from "@/lib/status";

/**
 * Meldung zu einer gescheiterten Statusänderung, an allen Stellen, die den Status setzen (Kopf der Asset-Seite, Dialog
 * „Verwerfen“, Urteile im Durchgang und in der Besetzung). Jeder Fehler läuft durch `errorText` mit dem Namensraum
 * `status`. Bei 409
 * `already_rejected` (jemand anderes hat die Version inzwischen mit einer anderen Begründung verworfen) steht darunter
 * die bestehende Begründung samt Urheber, der Zeitpunkt als `title`; ohne Begründung oder bei einer unbekannten Form von
 * `details` bleibt es beim ersten Satz.
 */
export function StatusError({ error }: { error: Error | null }) {
  const { t, i18n } = useTranslation();
  if (!error) return null;
  const existing = alreadyRejectedOf(error);
  const text = errorText(t, error, "status");
  if (!existing?.reason) {
    return (
      <p role="alert" className="text-destructive text-sm">
        {text}
      </p>
    );
  }
  return (
    <div role="alert" className="grid gap-1 text-sm">
      <p className="text-destructive">{text}</p>
      <p
        className="whitespace-pre-line break-words text-muted-foreground"
        title={existing.at ? formatDateTime(existing.at, i18n.resolvedLanguage) : undefined}
      >
        {t("status.alreadyRejected.reason", {
          by: existing.by?.name ?? t("comments.adminToken"),
          reason: existing.reason,
        })}
      </p>
    </div>
  );
}
