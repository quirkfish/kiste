import type { InboxReason } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon, CircleHelpIcon, MessageSquareIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SetBadge } from "@/components/asset-badges";
import { CastDetails } from "@/components/cast/cast-details";
import { CastPreview } from "@/components/cast/cast-preview";
import { NeededBadge } from "@/components/needed/needed-badge";
import { NeededButton } from "@/components/needed/needed-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type CastEntry, castUsageLabel, standOf } from "@/lib/cast";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Die Farbe eines Zustands; nur „Wartet auf dich“ und „Neu“ treten hervor, die übrigen sind ruhig. */
export const STATE_TONES: Record<CastEntry["state"], string> = {
  waiting: "bg-foreground text-background",
  new: "bg-signal/10 text-signal",
  in_game: "bg-status-approved text-status-approved-fg",
  needed: "bg-status-review text-status-review-fg",
  left_game: "bg-secondary text-muted-foreground",
  never: "bg-secondary text-muted-foreground",
};

/** Der Name eines Zustands; `never` heißt ohne Abgleich „Bestand“. */
export function stateLabelKey(state: CastEntry["state"], synced: boolean) {
  return state === "never" && !synced ? "cast.state.stock" : `cast.state.${state}`;
}

const REASON_ICONS: Partial<Record<InboxReason, typeof CheckIcon>> = {
  fix_reported: CheckIcon,
  mentioned: MessageSquareIcon,
};

/** Warum ein Asset auf dich wartet, als Marke (Gründe der Sicht `me`, ADR 0021). */
function ReasonChip({ reason }: { reason: InboxReason }) {
  const { t } = useTranslation();
  const Icon = REASON_ICONS[reason];
  return (
    <Badge className={cn("gap-1", reason === "fix_reported" && "bg-signal/10 text-signal")}>
      {Icon && <Icon className="size-3" aria-hidden />}
      {t([`cast.reason.${reason}`, `inbox.reason.${reason}`], { count: 0 })}
    </Badge>
  );
}

/** „bestätigt“ bzw. „verworfen“; „Entwurf“ und „In Prüfung“ zeigt die Besetzung nicht (ADR 0025). */
function VerdictBadge({ status }: { status: CastEntry["status"] }) {
  const { t } = useTranslation();
  if (status === "approved") {
    return (
      <Badge className="gap-1 bg-status-approved text-status-approved-fg">
        <CheckIcon className="size-3" aria-hidden />
        {t("cast.status.approved")}
      </Badge>
    );
  }
  if (status === "rejected") {
    return (
      <Badge className="gap-1 bg-status-rejected text-status-rejected-fg">
        <XIcon className="size-3" aria-hidden />
        {t("cast.status.rejected")}
      </Badge>
    );
  }
  return null;
}

/** Der Satz zum Stand: „ersetzt v2 · vor 3 Stunden · 3 Läufe“ (ADR 0025, Abschnitt 1). */
export function CastStand({
  entry,
  synced,
  now,
}: {
  entry: CastEntry;
  synced: boolean;
  now?: number;
}) {
  const { t, i18n } = useTranslation();
  const stand = standOf(entry, synced);
  const parts: string[] = [];
  if (stand?.key === "until") {
    const date = new Intl.DateTimeFormat(i18n.language, {
      day: "numeric",
      month: "numeric",
    }).format(new Date(stand.values.until));
    parts.push(t("cast.stand.until", { date }));
    if (stand.deletion) parts.push(t("cast.stand.deletion"));
  } else if (stand) {
    parts.push(t(`cast.stand.${stand.key}`, "values" in stand ? stand.values : {}));
  }
  parts.push(formatRelative(entry.changedAt, i18n.language, now));
  if (entry.runs > 0) parts.push(t("cast.runs", { count: entry.runs }));
  return <p className="min-w-0 text-muted-foreground text-xs">{parts.join(" · ")}</p>;
}

/** `projekt/asset` als Parameter der Asset-Seite. */
function waitingParams(ref: string) {
  const [project = "", asset = ""] = ref.split("/");
  return { project, asset };
}

/** Ein Link in der Zeile: am Handy 44 px (Tippfläche), die Schrift bleibt. */
const ROW_LINK =
  "inline-flex items-center break-words underline-offset-3 hover:underline max-lg:min-h-11 max-lg:min-w-11";

/**
 * Eine Zeile der Besetzung (ADR 0025): Vorschau, Name als Link zur Seite (Asset bzw. Set), der Pfad im Spiel (mit dem
 * Verbraucher davor, `castUsageLabel`; „+n“ für weitere) oder „nicht im Spiel“, Zustand, „bestätigt“/„verworfen“, bei „Wartet auf dich“ die Gründe und der Weg zur
 * Frage (Asset- bzw. Set-Seite), der Satz zum Stand und rechts die Aktionen: `actions` (die Urteile, #351) und „Verlauf“, das die Zeile aufklappt.
 * Aufgeklappt folgt `CastDetails` über die ganze Breite, mit `detailActions` (die Urteile, wenn sie nicht an der Zeile
 * stehen) und „Nehmen“ an den Kandidaten (`onTake`).
 */
export function CastRow({
  entry,
  project,
  synced,
  open,
  onToggle,
  actions,
  detailActions,
  onTake,
}: {
  entry: CastEntry;
  /** Slug des Projekts der Seite. */
  project: string;
  /** Hat das Projekt einen Abgleich mit dem Spiel? Ohne heißt `never` „Bestand“. */
  synced: boolean;
  open: boolean;
  onToggle: () => void;
  /** Weitere Aktionen vor „Verlauf“ (die Urteile, #351). */
  actions?: ReactNode;
  /** Aktionen oben im aufgeklappten Teil. */
  detailActions?: ReactNode;
  /** „Nehmen“ an einem Kandidaten im aufgeklappten Teil. */
  onTake?: (number: number) => void;
}) {
  const { t } = useTranslation();
  const detailsId = `cast-details-${entry.assetId}`;
  const isSet = entry.kind === "candidate_set";
  const { usage } = entry;
  return (
    <li
      data-cast-row={entry.name}
      className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 border-t py-2.5 lg:grid-cols-[4rem_minmax(0,1.2fr)_minmax(0,1.5fr)_auto]"
    >
      <CastPreview entry={entry} />
      <div className="grid min-w-0">
        {isSet ? (
          <Link
            to="/p/$project/sets/$set"
            params={{ project, set: entry.slug }}
            className={cn(ROW_LINK, "font-medium")}
          >
            {entry.name}
          </Link>
        ) : (
          <Link
            to="/p/$project/a/$asset"
            params={{ project, asset: entry.slug }}
            className={cn(ROW_LINK, "font-medium")}
          >
            {entry.name}
          </Link>
        )}
        {usage.path ? (
          <span className="flex min-w-0 items-baseline gap-1.5 font-mono text-muted-foreground text-xs">
            <code className="break-all">{castUsageLabel(usage)}</code>
            {usage.state === "in_game" && usage.morePaths > 0 && (
              <span title={t("cast.morePathsLabel", { count: usage.morePaths })}>
                {t("cast.morePaths", { count: usage.morePaths })}
              </span>
            )}
          </span>
        ) : (
          // Ohne Abgleich weiß Kiste nicht, was im Spiel ist (ADR 0025, Nachtrag).
          synced && <span className="text-muted-foreground text-xs">{t("cast.notInGame")}</span>
        )}
      </div>
      <div className="col-span-full grid min-w-0 gap-1 lg:col-span-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge className={cn("font-medium", STATE_TONES[entry.state])}>
            {t(stateLabelKey(entry.state, synced))}
          </Badge>
          {isSet && <SetBadge />}
          <NeededBadge purpose={entry.neededFor} />
          <VerdictBadge status={entry.status} />
          {entry.reasons.map((reason) => (
            <ReasonChip key={reason} reason={reason} />
          ))}
        </div>
        <CastStand entry={entry} synced={synced} />
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-1.5 lg:col-span-1 lg:justify-end">
        {actions}
        {!isSet && entry.state !== "in_game" && (
          <NeededButton
            project={project}
            assetId={entry.assetId}
            name={entry.name}
            purpose={entry.neededFor}
            size="sm"
          />
        )}
        {entry.waitingRef && (
          <Button asChild variant="outline" size="sm">
            {/* Was das Warten verursacht: das Asset selbst oder ein Lauf mit diesem Ziel (die Asset-Seite leitet ein Set
                auf seine Seite weiter). */}
            <Link to="/p/$project/a/$asset" params={waitingParams(entry.waitingRef)} search={{}}>
              <CircleHelpIcon />
              {t("cast.openWaiting")}
            </Link>
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          aria-label={t("cast.historyOf", { name: entry.name })}
          onClick={onToggle}
        >
          {t("cast.history")}
          <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      {open && (
        <CastDetails entry={entry} id={detailsId} verdicts={detailActions} onTake={onTake} />
      )}
    </li>
  );
}
