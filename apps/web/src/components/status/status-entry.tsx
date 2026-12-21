import type { Asset, StatusChange } from "@quirkfish/kiste-api";
import { useTranslation } from "react-i18next";
import { StatusBadge } from "@/components/asset-badges";
import { CommentAuthor } from "@/components/comments/comment-author";
import { VersionRef } from "@/components/comments/comment-item";
import { formatDateTime } from "@/lib/format";

/**
 * A status change with a reason as its own entry in the comments timeline: dashed border and read-only, since it is
 * not a comment (no reply, resolve or delete). `showVersion` shows which version it refers to when the timeline spans
 * several versions.
 */
export function StatusEntry({
  asset,
  change,
  shown,
  showVersion,
}: {
  asset: Asset;
  change: StatusChange;
  /** Number of the shown version. */
  shown: number;
  showVersion: boolean;
}) {
  const { t, i18n } = useTranslation();
  return (
    <li className="grid gap-1.5 rounded-lg border border-dashed bg-secondary/40 p-2.5">
      <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
        <CommentAuthor author={change.actor} />
        <span>{t("status.setTo")}</span>
        <StatusBadge status={change.to} />
        <time dateTime={change.createdAt}>
          {formatDateTime(change.createdAt, i18n.resolvedLanguage)}
        </time>
        {showVersion && <VersionRef asset={asset} number={change.version} shown={shown} />}
      </p>
      <p className="whitespace-pre-line break-words text-sm">{change.reason}</p>
    </li>
  );
}
