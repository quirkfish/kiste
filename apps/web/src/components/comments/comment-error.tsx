import { useTranslation } from "react-i18next";
import { errorText } from "@/lib/errors";

/**
 * Message for a failed step on a comment, in the UI language: the texts are under `comments.errors.<code>` (including
 * the conflict when deleting a comment with replies by others), otherwise under `errors.<code>`. The server's own
 * message is never shown. Without an error nothing.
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
