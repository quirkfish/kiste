import { Link } from "@tanstack/react-router";
import { BookmarkIcon, CircleHelpIcon, EllipsisIcon, MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VerdictDialogs, VerdictKeys } from "@/components/cast/verdict-actions";
import { pendingVerdict, type Verdicts } from "@/components/cast/verdicts";
import { NeededButton } from "@/components/needed/needed-button";
import { useHeldActions } from "@/components/sets/held";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCan } from "@/lib/can";
import type { CastEntry } from "@/lib/cast";
import { cn } from "@/lib/utils";

/**
 * What appears on a row (or card) on hover (ADR 0029, sections 6 and 7): from `lg` only on hover or focus within the
 * row (`group/row`), in 120 ms, without motion under `prefers-reduced-motion`; below `lg` and without a pointer (touch)
 * always. It stays visible while the row is expanded, a verdict is pending (`data-shown`) or the menu is open.
 */
export const REVEAL =
  "lg:opacity-0 lg:motion-safe:transition-opacity lg:duration-120 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:data-shown:opacity-100 lg:has-aria-expanded:opacity-100 lg:[@media(hover:none)]:opacity-100";

/** `project/asset` as parameters of the asset page. */
function waitingParams(ref: string) {
  const [project = "", asset = ""] = ref.split("/");
  return { project, asset };
}

/**
 * The one action of a cast row (ADR 0029, section 6): where `verdictPlace` names the row (`place` is `row`: "New",
 * reported fix), **Fits** and **None fits** (editor and up; 5 s hold and "Undo" as in ADR 0025), plus **Comment** in
 * the "…" menu (commenter and up). The menu always has **Needed for …** (editor and up, not in game, not a set) and
 * **History** (expands the row, `open`/`onToggle`). If something is waiting for you (`waitingRef`), the way to the
 * question is the row's action: in the list a button that stays visible (not only on hover), in the grid the first menu
 * entry. Verdicts in the other states are in the expanded part (`VerdictActions`).
 */
export function RowActions({
  entry,
  project,
  place,
  verdicts,
  onCommented,
  open,
  onToggle,
  compact = false,
  className,
}: {
  entry: CastEntry;
  project: string;
  place: "row" | "details" | "none";
  verdicts: Verdicts;
  onCommented?: () => void;
  open: boolean;
  onToggle: () => void;
  /** In the grid: "None fits" only as an icon, the way to the question in the menu (the name leads to the page). */
  compact?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const mayWrite = useCan(project, "write");
  const mayComment = useCan(project, "comment");
  const [dialog, setDialog] = useState<"none" | "comment" | "needed" | undefined>();
  const pending = pendingVerdict(useHeldActions(), entry.assetId);
  const judges = place === "row" && entry.currentVersion !== null;
  const canComment = judges && mayComment;
  const canNeed = mayWrite && entry.kind === "asset" && entry.state !== "in_game";
  const verdictDialog = dialog === "none" || dialog === "comment" ? dialog : undefined;
  const question = entry.waitingRef ? (
    // What causes the wait: the asset itself or a run with this target (the asset page redirects a set to its own
    // page).
    <Link to="/p/$project/a/$asset" params={waitingParams(entry.waitingRef)} search={{}}>
      <CircleHelpIcon />
      {t("cast.openWaiting")}
    </Link>
  ) : null;
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}>
      {question && !compact && (
        <Button asChild variant="outline" size="sm">
          {question}
        </Button>
      )}
      <div
        data-slot="row-actions"
        data-shown={open || pending ? "" : undefined}
        className={cn("flex min-w-0 flex-wrap items-center gap-1.5", REVEAL)}
      >
        {judges && (
          <VerdictKeys
            entry={entry}
            mayWrite={mayWrite}
            verdicts={verdicts}
            onNone={() => setDialog("none")}
            compact={compact}
          />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={t("cast.row.more", { name: entry.name })}
              title={t("cast.row.moreTitle")}
            >
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-48">
            {question && compact && <DropdownMenuItem asChild>{question}</DropdownMenuItem>}
            {canComment && (
              <DropdownMenuItem onSelect={() => setDialog("comment")}>
                <MessageSquareIcon />
                {t("cast.verdict.comment")}
              </DropdownMenuItem>
            )}
            {canNeed && (
              <DropdownMenuItem onSelect={() => setDialog("needed")}>
                <BookmarkIcon />
                {t(entry.neededFor ? "needed.change" : "needed.open")}
              </DropdownMenuItem>
            )}
            <DropdownMenuCheckboxItem checked={open} onCheckedChange={onToggle}>
              {t("cast.history")}
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {/* The dialogs are only created on open: that way a hundred rows hold no queries and mutations ready. */}
      {judges && verdictDialog && (
        <VerdictDialogs
          entry={entry}
          project={project}
          dialog={verdictDialog}
          onDialogChange={setDialog}
          verdicts={verdicts}
          mayComment={canComment}
          onJudged={(judged) => judged === "comment" && onCommented?.()}
        />
      )}
      {canNeed && dialog === "needed" && (
        <NeededButton
          project={project}
          assetId={entry.assetId}
          name={entry.name}
          purpose={entry.neededFor}
          open={dialog === "needed"}
          onOpenChange={(next) => setDialog(next ? "needed" : undefined)}
        />
      )}
    </div>
  );
}
