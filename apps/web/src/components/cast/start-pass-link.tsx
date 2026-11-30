import type { AssetType } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { PlayIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CrateCount } from "@/components/crate";
import { Button } from "@/components/ui/button";
import { useCan, useRole } from "@/lib/can";

/**
 * „Durchgang starten · n“ in Projektfarbe (Taste `crate`, ADR 0029, Abschnitte 2 und 6): an der Kachel des Starts, im Kopf
 * der Projektseite und im Dock unter der Liste derselbe Baustein mit demselben Namen („Start pass, n new“), damit ein
 * Screenreader zum selben Ziel nicht zwei Namen liest. Die Orte trennt `data-slot` am Umfeld. Wer weder kommentieren noch
 * urteilen darf (Betrachter), kann im Durchgang nur blättern; für ihn heißt die Taste „Ansehen · n“. Solange die Rolle
 * lädt, steht „Durchgang starten“ da (kein Flackern für die Mehrheit).
 */
export function StartPassLink({
  project,
  count,
  type,
  size,
  className,
}: {
  project: string;
  count: number;
  /** Der Typfilter der Liste, den der Durchgang mitnimmt. */
  type?: AssetType;
  size?: "default" | "lg";
  className?: string;
}) {
  const { t } = useTranslation();
  const mayComment = useCan(project, "comment");
  const { loading } = useRole(project);
  const viewOnly = !loading && !mayComment;
  return (
    <Button asChild variant="crate" size={size} className={className}>
      <Link
        to="/p/$project/durchgang"
        params={{ project }}
        search={{ type, at: undefined }}
        aria-label={t(viewOnly ? "cast.viewPassLabel" : "cast.startPassLabel", { count })}
      >
        <PlayIcon className="fill-current" />
        {t(viewOnly ? "cast.viewPass" : "cast.startPass")}
        <CrateCount>{count}</CrateCount>
      </Link>
    </Button>
  );
}
