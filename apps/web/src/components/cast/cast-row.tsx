import type { InboxReason } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SetBadge } from "@/components/asset-badges";
import { CastDetails } from "@/components/cast/cast-details";
import { CastPreview } from "@/components/cast/cast-preview";
import { NeededBadge } from "@/components/needed/needed-badge";
import { Badge } from "@/components/ui/badge";
import { HangTag, type HangTagTone } from "@/components/ui/hang-tag";
import { type CastEntry, castUsageLabel, standOf } from "@/lib/cast";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Der Ton des Anhängers je Zustand (ADR 0029, `state-*`); `never` ohne Abgleich steht als `stock` (`StateTag`). */
const STATE_TONES: Record<CastEntry["state"], HangTagTone> = {
  waiting: "attn",
  new: "new",
  in_game: "game",
  needed: "need",
  left_game: "left",
  never: "never",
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
export function ReasonChip({ reason, className }: { reason: InboxReason; className?: string }) {
  const { t } = useTranslation();
  const Icon = REASON_ICONS[reason];
  return (
    <Badge
      className={cn("gap-1", reason === "fix_reported" && "bg-signal/10 text-signal", className)}
    >
      {Icon && <Icon className="size-3" aria-hidden />}
      {t([`cast.reason.${reason}`, `start.reason.${reason}`], { count: 0 })}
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
  className,
}: {
  entry: CastEntry;
  synced: boolean;
  now?: number;
  className?: string;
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
  return (
    <p className={cn("min-w-0 text-muted-foreground text-xs", className)}>{parts.join(" · ")}</p>
  );
}

/** Ein Link in der Zeile: am Handy 44 px (Tippfläche), die Schrift bleibt. */
const ROW_LINK =
  "inline-flex min-w-0 items-center wrap-anywhere underline-offset-3 hover:underline max-lg:min-h-11 max-lg:min-w-11";

/** Der Name als Link zur Seite des Assets bzw. Sets. */
export function CastName({
  entry,
  project,
  className,
}: {
  entry: CastEntry;
  project: string;
  className?: string;
}) {
  return entry.kind === "candidate_set" ? (
    <Link
      to="/p/$project/sets/$set"
      params={{ project, set: entry.slug }}
      className={cn(ROW_LINK, className)}
    >
      {entry.name}
    </Link>
  ) : (
    <Link
      to="/p/$project/a/$asset"
      params={{ project, asset: entry.slug }}
      className={cn(ROW_LINK, className)}
    >
      {entry.name}
    </Link>
  );
}

/** Der Anhänger des Zustands (`HangTag`); `never` heißt ohne Abgleich „Bestand“. */
export function StateTag({ state, synced }: { state: CastEntry["state"]; synced: boolean }) {
  const { t } = useTranslation();
  return (
    <HangTag tone={state === "never" && !synced ? "stock" : STATE_TONES[state]}>
      {t(stateLabelKey(state, synced))}
    </HangTag>
  );
}

/**
 * Eine Zeile der Besetzung (ADR 0025; Optik ADR 0029, Abschnitt 6): Vorschau, Name als Link zur Seite (Asset bzw. Set),
 * der Pfad im Spiel (mit dem Verbraucher davor, `castUsageLabel`; „+n“ für weitere) oder „nicht im Spiel“, der Anhänger
 * des Zustands, „bestätigt“/„verworfen“, „gebraucht für“, bei „Wartet auf dich“ die Gründe, der Satz zum Stand und rechts
 * die eine Handlung (`actions`, `RowActions`: bei Zeiger oder Fokus, am Handy immer). Aufgeklappt folgt `CastDetails`
 * über die ganze Breite, mit `detailActions` (die Urteile, wenn sie nicht an der Zeile stehen) und „Nehmen“ an den
 * Kandidaten (`onTake`).
 */
export function CastRow({
  entry,
  project,
  synced,
  open,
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
  /** Die Handlung der Zeile (`RowActions`). */
  actions?: ReactNode;
  /** Aktionen oben im aufgeklappten Teil. */
  detailActions?: ReactNode;
  /** „Nehmen“ an einem Kandidaten im aufgeklappten Teil. */
  onTake?: (number: number) => void;
}) {
  const { t } = useTranslation();
  const isSet = entry.kind === "candidate_set";
  const { usage } = entry;
  return (
    <li
      data-cast-row={entry.name}
      data-open={open ? "" : undefined}
      className="group/row grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-row bg-card p-2 pr-3 shadow-edge ring-1 ring-border transition-shadow duration-120 hover:ring-[var(--crate,var(--ring))] motion-reduce:transition-none data-open:ring-[var(--crate,var(--ring))] lg:grid-cols-[6rem_minmax(0,1.3fr)_minmax(0,1.5fr)_auto] lg:gap-x-4 lg:pr-3.5"
    >
      <CastPreview entry={entry} className="h-12 w-16 rounded-[14px] lg:w-24" />
      {/* `minmax(0,1fr)`: Eine `auto`-Spur wüchse mit einem langen Namen ohne Leerzeichen über die Zeile hinaus. */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
        <CastName entry={entry} project={project} className="type-row-title" />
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
      <div className="col-start-2 grid min-w-0 gap-1 lg:col-start-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <StateTag state={entry.state} synced={synced} />
          {isSet && <SetBadge />}
          <NeededBadge purpose={entry.neededFor} />
          <VerdictBadge status={entry.status} />
          {entry.reasons.map((reason) => (
            <ReasonChip key={reason} reason={reason} />
          ))}
        </div>
        <CastStand entry={entry} synced={synced} />
      </div>
      <div className="col-span-full flex min-w-0 lg:col-span-1 lg:col-start-4 lg:justify-end">
        {actions}
      </div>
      {open && (
        <CastDetails
          entry={entry}
          id={castDetailsId(entry)}
          verdicts={detailActions}
          onTake={onTake}
        />
      )}
    </li>
  );
}

/** Die Kennung des aufgeklappten Teils eines Eintrags. */
export const castDetailsId = (entry: Pick<CastEntry, "assetId">) => `cast-details-${entry.assetId}`;
