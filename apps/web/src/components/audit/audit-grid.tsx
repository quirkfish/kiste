// biome-ignore-all lint/a11y/useSemanticElements: Das Raster besteht aus Elementen mit ARIA-Rollen, damit es auf dem Handy zur Liste werden kann (wie `hit-table.tsx`).
// biome-ignore-all lint/a11y/useFocusableInteractive: Zeilen und Zellen sind Struktur, keine Bedienelemente (kein `grid`); bedient wird, was darin steht.
import type { AuditEvent } from "@kiste/api";
import { AUDIT_ACTIONS } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowUpRightIcon } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Actor } from "@/components/actor";
import { Badge } from "@/components/ui/badge";
import { targetFilter, targetPage } from "@/lib/audit";
import { formatDateTime, formatRelative } from "@/lib/format";

/**
 * Spalten: Zeit, Wer, Was, Ziel. Ist das Raster schmal (Handy), stehen sie untereinander; maßgeblich ist die Breite des
 * Rasters (`@container`), nicht die der Seite. Die Details gehen in beiden Fällen über die ganze Breite.
 */
const COLUMNS =
  "grid grid-cols-1 gap-x-4 gap-y-1 @3xl:grid-cols-[8rem_minmax(0,13rem)_minmax(0,1fr)_minmax(0,14rem)]";

const KNOWN = new Set<string>(AUDIT_ACTIONS);

/** Text der Aktion (`audit.action.<objekt>.<verb>`); eine unbekannte Aktion (neuer Server, alte Oberfläche) zeigt ihren Code. */
export function useActionText() {
  const { t, i18n } = useTranslation();
  return (action: string) =>
    KNOWN.has(action) && i18n.exists(`audit.action.${action}`)
      ? t(`audit.action.${action}`)
      : action;
}

/** Wer gehandelt hat: Admin-Token, System oder die Person mit Marke und `@handle`, dazu „deaktiviert“ und „vorsigniert“. */
function ActorCell({ event }: { event: AuditEvent }) {
  const { t } = useTranslation();
  const { actor } = event;
  if (actor.auth === "admin" || actor.auth === "system") {
    return <span className="font-medium">{t(`audit.auth.${actor.auth}`)}</span>;
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      {actor.kind && actor.handle && <Actor user={{ kind: actor.kind, name: actor.handle }} />}
      <span className="mono break-all">
        {actor.handle ? `@${actor.handle}` : t("audit.unknownActor")}
      </span>
      {actor.disabled && <Badge>{t("audit.disabled")}</Badge>}
      {event.via === "presigned" && (
        <Badge title={t("audit.presignedTitle")}>{t("audit.presigned")}</Badge>
      )}
    </span>
  );
}

/**
 * Das Ziel: Ein Klick setzt den Filter danach; Projekt, Asset und Version führen über das Pfeilsymbol zusätzlich auf ihre
 * Seite, wenn der Slug des Projekts bekannt ist.
 */
function TargetCell({
  event,
  onTarget,
}: {
  event: AuditEvent;
  onTarget: (target: string) => void;
}) {
  const { t } = useTranslation();
  const { target } = event;
  if (!target) return <span className="text-muted-foreground">–</span>;
  const label = target.ref ?? targetFilter(target);
  const page = targetPage(event);
  return (
    <span className="flex min-w-0 items-center gap-1">
      <button
        type="button"
        onClick={() => onTarget(targetFilter(target))}
        aria-label={t("audit.filterTarget", { target: label })}
        title={t("audit.filterTarget", { target: label })}
        className="mono min-w-0 break-all rounded text-left text-sm outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:min-h-11 max-lg:min-w-11"
      >
        {label}
      </button>
      {page && (
        <Link
          {...page}
          aria-label={t("audit.openTarget", { target: label })}
          title={t("audit.openTarget", { target: label })}
          className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:size-11"
        >
          <ArrowUpRightIcon className="size-4" aria-hidden />
        </Link>
      )}
    </span>
  );
}

const AuditRow = memo(function AuditRow({
  event,
  onTarget,
}: {
  event: AuditEvent;
  onTarget: (target: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const actionText = useActionText();
  const lang = i18n.resolvedLanguage;
  const hasDetails = Object.keys(event.details).length > 0 || event.requestId !== null;
  return (
    <div
      role="row"
      data-audit-id={event.id}
      className={cn(COLUMNS, "border-b px-3 py-2.5 text-sm last:border-b-0")}
    >
      <div role="cell" className="text-muted-foreground text-xs @3xl:text-sm">
        <time dateTime={event.at} title={formatDateTime(event.at, lang)}>
          {formatRelative(event.at, lang)}
        </time>
      </div>
      <div role="cell" className="min-w-0">
        <ActorCell event={event} />
      </div>
      <div role="cell" className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span>{actionText(event.action)}</span>
        {event.count > 1 && (
          <span
            className="mono text-muted-foreground text-xs"
            title={
              event.lastAt
                ? t("audit.countTitle", {
                    count: event.count,
                    time: formatDateTime(event.lastAt, lang),
                  })
                : undefined
            }
          >
            {t("audit.count", { count: event.count })}
          </span>
        )}
      </div>
      <div role="cell" className="min-w-0">
        <TargetCell event={event} onTarget={onTarget} />
      </div>
      {hasDetails && (
        <div role="cell" className="col-span-full">
          <details className="group">
            <summary className="w-fit cursor-pointer select-none rounded text-muted-foreground text-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-lg:flex max-lg:min-h-11 max-lg:min-w-11 max-lg:items-center">
              {t("audit.details.summary")}
            </summary>
            <pre className="mono mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-secondary p-2 text-xs">
              {JSON.stringify(event.details, null, 2)}
              {event.requestId !== null && `\n${t("audit.details.requestId")}: ${event.requestId}`}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
});

/** Die Einträge als Raster (`role="table"`), neueste zuerst; auf dem Handy eine Liste ohne Kopfzeile. */
export function AuditGrid({
  events,
  onTarget,
}: {
  events: readonly AuditEvent[];
  onTarget: (target: string) => void;
}) {
  const { t } = useTranslation();
  const heading = "font-semibold text-muted-foreground text-xs uppercase tracking-wide";
  return (
    <div role="table" aria-label={t("audit.list")} className="@container rounded-xl border">
      <div role="row" className={cn(COLUMNS, "border-b bg-secondary/40 px-3 py-2 @max-3xl:hidden")}>
        {(["time", "actor", "action", "target"] as const).map((column) => (
          <span key={column} role="columnheader" className={heading}>
            {t(`audit.columns.${column}`)}
          </span>
        ))}
      </div>
      <div role="rowgroup">
        {events.map((event) => (
          <AuditRow key={event.id} event={event} onTarget={onTarget} />
        ))}
      </div>
    </div>
  );
}
