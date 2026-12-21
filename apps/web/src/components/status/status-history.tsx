import type { StatusChange } from "@quirkfish/kiste-api";
import { ArrowRightIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { StatusBadge } from "@/components/asset-badges";
import { CommentAuthor } from "@/components/comments/comment-author";
import { formatDateTime } from "@/lib/format";

/**
 * History of a version's status changes (F-52) in the versions panel, collapsed: who changed from which status to which
 * and when, with the reason if there is one. Without changes nothing is shown.
 */
export function StatusHistory({ changes }: { changes: readonly StatusChange[] }) {
  const { t, i18n } = useTranslation();
  if (changes.length === 0) return null;
  return (
    <details className="text-xs">
      <summary className="w-fit cursor-pointer rounded-md py-0.5 hover:underline max-lg:flex max-lg:min-h-11 max-lg:items-center">
        {t("status.history", { count: changes.length })}
      </summary>
      <ol className="mt-1 grid gap-2 border-l pl-2.5">
        {changes.map((change) => (
          <li key={change.id} className="grid gap-0.5">
            <p className="flex flex-wrap items-center gap-1">
              <StatusBadge status={change.from} />
              <ArrowRightIcon className="size-3 text-muted-foreground" aria-hidden />
              <span className="sr-only">{t("status.to")}</span>
              <StatusBadge status={change.to} />
            </p>
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
              <CommentAuthor author={change.actor} />
              <time dateTime={change.createdAt}>
                {formatDateTime(change.createdAt, i18n.resolvedLanguage)}
              </time>
            </p>
            {change.reason && <p className="whitespace-pre-line break-words">{change.reason}</p>}
          </li>
        ))}
      </ol>
    </details>
  );
}
