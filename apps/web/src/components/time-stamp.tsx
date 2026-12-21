import type { SearchHit } from "@quirkfish/kiste-api";
import { ActivityIcon, CalendarPlusIcon, LayersPlusIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatDateTime, formatMoment } from "@/lib/format";
import { useToday } from "@/lib/hooks";
import { hitTime, type TimeKind } from "@/lib/time-groups";
import { cn } from "@/lib/utils";

const ICONS: Record<TimeKind, typeof ActivityIcon> = {
  created: CalendarPlusIcon,
  version: LayersPlusIcon,
  updated: ActivityIcon,
};

/**
 * A point in time by the calendar ("yesterday 09:15"), on its own line and never truncated. `label` says what happened
 * then: read out before the time, and with the exact date in the title.
 */
export function TimeStamp({
  iso,
  label,
  icon: Icon,
  className,
}: {
  iso: string;
  label: string;
  icon?: typeof ActivityIcon;
  className?: string;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  // At midnight "today" becomes "yesterday".
  useToday();
  return (
    <time
      dateTime={iso}
      title={`${label}: ${formatDateTime(iso, locale)}`}
      className={cn(
        "flex items-center gap-1 text-muted-foreground text-xs tabular-nums",
        className,
      )}
    >
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      <span className="sr-only">{label}: </span>
      <span>{formatMoment(iso, locale)}</span>
    </time>
  );
}

/** The time of a hit that the list is sorted by (`TimeKind`), with an icon and a name for what it means. */
export function HitTime({
  hit,
  kind,
  className,
}: {
  hit: SearchHit;
  kind: TimeKind;
  className?: string;
}) {
  const { t } = useTranslation();
  const time = hitTime(hit, kind);
  const label = time.kind === "version" && hit.kind === "candidate_set" ? "candidate" : time.kind;
  return (
    <TimeStamp
      iso={time.iso}
      label={t(`library.time.${label}`)}
      icon={ICONS[time.kind]}
      className={className}
    />
  );
}
