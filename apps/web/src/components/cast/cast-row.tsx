import type { InboxReason } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { ActivityIcon, CheckIcon, MessageSquareIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SetBadge } from "@/components/asset-badges";
import { CastDetails } from "@/components/cast/cast-details";
import { CastPreview } from "@/components/cast/cast-preview";
import { NeededBadge } from "@/components/needed/needed-badge";
import { TimeStamp } from "@/components/time-stamp";
import { Badge } from "@/components/ui/badge";
import { HangTag, type HangTagTone } from "@/components/ui/hang-tag";
import { type CastEntry, castUsageLabel, standOf } from "@/lib/cast";
import { cn } from "@/lib/utils";

/** The tag's tone per state (ADR 0029, `state-*`); `never` without a game sync shows as `stock` (`StateTag`). */
const STATE_TONES: Record<CastEntry["state"], HangTagTone> = {
  waiting: "attn",
  new: "new",
  in_game: "game",
  needed: "need",
  left_game: "left",
  never: "never",
};

/** The name of a state; without a game sync `never` is called "Inventory". */
export function stateLabelKey(state: CastEntry["state"], synced: boolean) {
  return state === "never" && !synced ? "cast.state.stock" : `cast.state.${state}`;
}

const REASON_ICONS: Partial<Record<InboxReason, typeof CheckIcon>> = {
  fix_reported: CheckIcon,
  mentioned: MessageSquareIcon,
};

/** Why an asset is waiting for you, as a badge (reasons of the `me` view, ADR 0021). */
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

/** "approved" or "rejected"; the cast does not show "Draft" and "In review" (ADR 0025). */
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

/** When the entry last changed, on its own line: next to the status sentence it was the first thing to be cut off. */
export function CastTime({ entry }: { entry: CastEntry }) {
  const { t } = useTranslation();
  return <TimeStamp iso={entry.changedAt} label={t("cast.changed")} icon={ActivityIcon} />;
}

/** The status sentence: "replaces v2 · 3 runs" (ADR 0025, section 1); nothing if there is nothing to say. */
export function CastStand({
  entry,
  synced,
  className,
}: {
  entry: CastEntry;
  synced: boolean;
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
  if (entry.runs > 0) parts.push(t("cast.runs", { count: entry.runs }));
  if (parts.length === 0) return null;
  return (
    <p className={cn("min-w-0 text-muted-foreground text-xs", className)}>{parts.join(" · ")}</p>
  );
}

/** A link in the row: 44 px on phones (tap target), the font stays. */
const ROW_LINK =
  "inline-flex min-w-0 items-center wrap-anywhere underline-offset-3 hover:underline max-lg:min-h-11 max-lg:min-w-11";

/** The name as a link to the asset or set page. */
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

/** The state tag (`HangTag`); without a game sync `never` is called "Inventory". */
export function StateTag({ state, synced }: { state: CastEntry["state"]; synced: boolean }) {
  const { t } = useTranslation();
  return (
    <HangTag tone={state === "never" && !synced ? "stock" : STATE_TONES[state]}>
      {t(stateLabelKey(state, synced))}
    </HangTag>
  );
}

/**
 * A cast row (ADR 0025; look ADR 0029, section 6): preview, name as a link to the page (asset or set), the in-game path
 * (preceded by the consumer, `castUsageLabel`; "+n" for more) or "not in game", the state tag, "approved"/"rejected",
 * "needed for", for "Waiting for you" the reasons, the status sentence, the time of the last change and on the right the one action (`actions`,
 * `RowActions`: on hover or focus, always on phones). When expanded, `CastDetails` follows across the full width, with
 * `detailActions` (the verdicts, unless they are on the row) and "Take" on the candidates (`onTake`).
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
  /** Slug of the page's project. */
  project: string;
  /** Does the project have a game sync? Without one, `never` is called "Inventory". */
  synced: boolean;
  open: boolean;
  /** The row's action (`RowActions`). */
  actions?: ReactNode;
  /** Actions at the top of the expanded part. */
  detailActions?: ReactNode;
  /** "Take" on a candidate in the expanded part. */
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
      {/* `minmax(0,1fr)`: an `auto` track would grow past the row with a long name without spaces. */}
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
          // Without a game sync Kiste does not know what is in game (ADR 0025, addendum).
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
        <CastTime entry={entry} />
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

/** The ID of an entry's expanded part. */
export const castDetailsId = (entry: Pick<CastEntry, "assetId">) => `cast-details-${entry.assetId}`;
