import type { UserRef } from "@quirkfish/kiste-api";
import { BotIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Who did something, as a badge (ADR 0012): agents are rounded squares with a robot icon, humans circles with their
 * initial. The shape carries the distinction, not the colour; screen readers hear the kind (`img` with a name), except
 * with `decorative` (where the "Agents" heading already says it). `md` is the size for the sidebar and cards, `sm` for
 * rows.
 */
export function Actor({
  user,
  size = "sm",
  decorative = false,
  className,
}: {
  user: Pick<UserRef, "kind" | "name">;
  size?: "sm" | "md";
  decorative?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const agent = user.kind === "agent";
  return (
    <span
      {...(decorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": t(`comments.kind.${user.kind}`) })}
      className={cn(
        "grid shrink-0 place-items-center",
        agent
          ? "bg-primary text-primary-foreground"
          : "rounded-full bg-muted-foreground font-bold text-card",
        size === "sm" ? "size-4 text-[10px]" : "size-6 text-xs",
        agent && (size === "sm" ? "rounded-[5px]" : "rounded-[7px]"),
        className,
      )}
    >
      {agent ? (
        <BotIcon className={size === "sm" ? "size-[11px]" : "size-3.5"} aria-hidden />
      ) : (
        <span aria-hidden>{Array.from(user.name)[0]?.toUpperCase()}</span>
      )}
    </span>
  );
}
