import type { SearchHit } from "@quirkfish/kiste-api";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/**
 * A set's pick in lists (library, search, preview, a project's sets; ADR 0020, ADR 0021). "Picked: #3" only after a
 * human decision; before that the pick is the agent's favorite, shown as "Agent's favorite: #3". After "None fits"
 * (`decision` `none`) the pick stays stored but its version is rejected: then "Rejected: #3", like the set's tile.
 * Nothing without a pick. `favorite` (an asset's runs) also names, after a decision, a favorite that is not the pick:
 * "Picked: #3 · Agent's favorite: #1". The number of candidates is already shown there as a badge or text.
 */
export function SetPick({
  pick,
  decision,
  favorite = null,
  className,
}: {
  pick: number | null;
  decision: SearchHit["decision"];
  favorite?: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  if (pick === null) return null;
  const choice =
    decision === null
      ? t("sets.summary.favorite", { number: pick })
      : t(decision === "none" ? "sets.summary.rejected" : "sets.summary.pick", { number: pick });
  // Without a decision the pick is the favorite, which is already shown.
  const other =
    decision !== null && favorite !== null && favorite !== pick
      ? t("sets.summary.favorite", { number: favorite })
      : null;
  return (
    <p data-slot="set-pick" className={cn("text-muted-foreground text-xs", className)}>
      {other === null ? choice : `${choice} · ${other}`}
    </p>
  );
}
