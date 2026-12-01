import { useTranslation } from "react-i18next";
import { errorText } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { alreadyRejectedOf } from "@/lib/status";

/**
 * Message for a failed status change, wherever the status is set (asset page header, "Reject" dialog, verdicts in the
 * pass and in the cast). Every error goes through `errorText` with the `status` namespace. On 409 `already_rejected`
 * (someone else has meanwhile rejected the version with a different reason) the existing reason and its author follow,
 * with the time as `title`; without a reason or with an unknown shape of `details` only the first sentence is shown.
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
