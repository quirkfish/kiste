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
 * Was an einer Zeile (oder Karte) am Zeiger erscheint (ADR 0029, Abschnitte 6 und 7): ab `lg` erst bei Zeiger oder Fokus
 * in der Zeile (`group/row`), in 120 ms, ohne Bewegung mit `prefers-reduced-motion`; unter `lg` und ohne Zeiger (Touch)
 * immer. Offen bleibt es, solange die Zeile aufgeklappt ist, ein Urteil wartet (`data-shown`) oder das Menü offen ist.
 */
export const REVEAL =
  "lg:opacity-0 lg:motion-safe:transition-opacity lg:duration-120 lg:group-hover/row:opacity-100 lg:group-focus-within/row:opacity-100 lg:data-shown:opacity-100 lg:has-aria-expanded:opacity-100 lg:[@media(hover:none)]:opacity-100";

/** `projekt/asset` als Parameter der Asset-Seite. */
function waitingParams(ref: string) {
  const [project = "", asset = ""] = ref.split("/");
  return { project, asset };
}

/**
 * Die eine Handlung einer Zeile der Besetzung (ADR 0029, Abschnitt 6): wo `verdictPlace` die Zeile nennt (`place` ist
 * `row`: „Neu“, gemeldete Korrektur), **Passt** und **Keiner passt** (ab Bearbeiter; Haltezeit 5 s und „Rückgängig“ wie in
 * ADR 0025) und im Menü „…“ dazu **Kommentieren** (ab Kommentator). Das Menü hat immer **Gebraucht für …** (ab Bearbeiter,
 * nicht im Spiel, kein Set) und **Verlauf** (klappt die Zeile auf, `open`/`onToggle`). Wartet etwas auf dich
 * (`waitingRef`), ist der Weg zur Frage die Handlung der Zeile: in der Liste ein Knopf, der immer sichtbar bleibt (nicht am
 * Zeiger), im Raster der erste Eintrag des Menüs. Die Urteile in den übrigen Zuständen stehen im Aufgeklappten
 * (`VerdictActions`).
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
  /** Im Raster: „Keiner passt“ nur als Zeichen, der Weg zur Frage im Menü (der Name führt zur Seite). */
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
    // Was das Warten verursacht: das Asset selbst oder ein Lauf mit diesem Ziel (die Asset-Seite leitet ein Set auf seine
    // Seite weiter).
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
      {/* Die Dialoge entstehen erst beim Öffnen: Hundert Zeilen halten so keine Abfragen und Mutationen bereit. */}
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
