import type { AssetType } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { PlayIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CrateCount } from "@/components/crate";
import { Button } from "@/components/ui/button";
import { useCan, useRole } from "@/lib/can";

/**
 * "Start pass · n" in the project color (`crate` button, ADR 0029, sections 2 and 6): on the start page tile, in the
 * project page header and in the dock below the list, the same building block with the same name ("Start pass, n
 * new"), so a screen reader does not read two names for the same target. `data-slot` on the surroundings tells the
 * places apart. Someone who may neither comment nor judge (viewer) can only browse in the pass; for them the button
 * says "View · n". While the role loads, "Start pass" is shown (no flicker for the majority).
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
  /** The list's type filter, which the pass carries along. */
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
