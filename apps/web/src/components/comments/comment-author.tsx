import type { UserRef } from "@quirkfish/kiste-api";
import { BotIcon, KeyRoundIcon, UserIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

/**
 * Who commented or resolved: human or agent with icon and name (the handle is in the tooltip), without a user the
 * admin token. Screen readers also hear the kind, which otherwise is only in the icon.
 */
export function CommentAuthor({ author }: { author: UserRef | null }) {
  const { t } = useTranslation();
  if (!author) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground">
        <KeyRoundIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t("comments.adminToken")}</span>
      </span>
    );
  }
  const Icon = author.kind === "agent" ? BotIcon : UserIcon;
  return (
    <span
      title={`@${author.handle}`}
      className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground"
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{author.name}</span>
      <span className="sr-only">({t(`comments.kind.${author.kind}`)})</span>
    </span>
  );
}
