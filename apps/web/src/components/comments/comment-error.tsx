import { useTranslation } from "react-i18next";
import { errorText } from "@/lib/errors";

/**
 * Meldung zu einem fehlgeschlagenen Schritt an einem Kommentar, in der Sprache der Oberfläche: Die Texte stehen unter
 * `comments.errors.<code>` (so auch der Konflikt beim Löschen eines Kommentars mit Antworten anderer), sonst unter
 * `errors.<code>`. Die Meldung des Servers selbst ist nur deutsch und erscheint nie. Ohne Fehler nichts.
 */
export function CommentError({ error }: { error: Error | null }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <p role="alert" className="text-destructive text-sm">
      {errorText(t, error, "comments")}
    </p>
  );
}
