import type { UserRef } from "@kiste/api";
import { BotIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * Wer etwas getan hat, als Marke (ADR 0012): Agenten sind abgerundete Quadrate mit Roboter-Symbol, Menschen Kreise mit dem
 * Anfangsbuchstaben. Die Form trägt die Unterscheidung, nicht die Farbe; Screenreader hören die Art (`img` mit Namen),
 * außer mit `decorative` (wo schon die Überschrift „Agenten“ sie sagt). `md` ist die Größe der Seitenleiste und der
 * Karten, `sm` die der Zeilen.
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
