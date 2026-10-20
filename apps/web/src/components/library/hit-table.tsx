// biome-ignore-all lint/a11y/useSemanticElements: Die Tabelle besteht aus Raster-Elementen mit ARIA-Rollen, damit sie auf dem Handy zur Liste werden kann (`display` von `<table>` nimmt ihr in manchen Browsern die Semantik).
// biome-ignore-all lint/a11y/useFocusableInteractive: Zeilen und Zellen sind hier Struktur, keine Bedienelemente (kein `grid`); bedient wird, was darin steht.
import type { SearchHit } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { setSummaryQuery } from "@/api";
import { OpenCommentsBadge, SetBadge, StatusBadge } from "@/components/asset-badges";
import { HitDetails, MatchedIn, Thumbnail } from "@/components/asset-card";
import { Highlight } from "@/components/highlight";
import { SetProgress } from "@/components/sets/set-progress";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatRelative } from "@/lib/format";

/**
 * Die Spalten der Tabelle: Kästchen, Vorschau, Name mit Beschreibung, Status und Aktivität. Auf dem Handy bleibt eine
 * Spalte neben Kästchen und Vorschau: Status und Aktivität rücken unter den Namen (siehe `NEXT_TO_NAME`).
 */
const COLUMNS =
  "grid grid-cols-[auto_5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 md:grid-cols-[2.25rem_8rem_minmax(0,1fr)_11rem_6rem] md:gap-x-4";
const NEXT_TO_NAME = "col-start-3 md:col-start-auto";

/** Der Fortschritt eines Sets; die Zähler gibt es erst mit dem Set selbst, die Zeile steht davor schon da. */
function SetProgressLine({ id }: { id: string }) {
  const summary = useQuery(setSummaryQuery(id));
  if (!summary.data) return null;
  return (
    <div className="w-full">
      <SetProgress counts={summary.data.counts} />
    </div>
  );
}

/** Status der Zeile: bei Assets Marke und Version, bei Sets die Marke „Kandidaten-Set“ mit Fortschrittsbalken. */
function StatusCell({ hit }: { hit: SearchHit }) {
  const { t } = useTranslation();
  const isSet = hit.kind === "candidate_set";
  return (
    <div className="grid content-start justify-items-start gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {isSet ? (
          <>
            <SetBadge />
            {hit.currentVersion !== null && (
              <Badge>{t("sets.count", { count: hit.currentVersion })}</Badge>
            )}
          </>
        ) : (
          <>
            {hit.status && <StatusBadge status={hit.status} />}
            <span className="mono text-muted-foreground text-xs">
              {hit.currentVersion === null
                ? t("library.row.noVersion")
                : t("library.row.version", { number: hit.currentVersion })}
            </span>
          </>
        )}
        {hit.archivedAt && <Badge>{t("assets.archived")}</Badge>}
        {hit.openComments > 0 && <OpenCommentsBadge count={hit.openComments} />}
      </div>
      {isSet && <SetProgressLine id={hit.id} />}
    </div>
  );
}

type RowProps = {
  hit: SearchHit;
  /** Name des Projekts am Treffer, wenn die Liste mehrere Projekte umfasst. */
  projectName?: string;
  /** Der Cursor (siehe `HitPick`). */
  current: boolean;
  selected: boolean;
  onCurrent: (id: string) => void;
  onToggle: (hit: SearchHit) => void;
  /** Öffnet die Vorschau; `opener` ist das Element, zu dem der Fokus beim Schließen zurückkehrt. */
  onPreview: (id: string, opener: HTMLElement) => void;
};

/**
 * Eine Zeile der Tabelle. Mit `memo`: Bei langen Listen (endloses Scrollen) rendert ein neues Nachladen nur die neuen
 * Zeilen, und ein Wechsel des Cursors nur die beiden betroffenen.
 */
const HitRow = memo(function HitRow({
  hit,
  projectName,
  current,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: RowProps) {
  const { t, i18n } = useTranslation();
  const isSet = hit.kind === "candidate_set";
  const name = hit.highlights?.name ? <Highlight html={hit.highlights.name} /> : hit.name;
  return (
    <div
      role="row"
      data-hit-id={hit.id}
      aria-current={current || undefined}
      // Der Fokus eines Elements der Zeile (Tab, Klick) macht sie zum Cursor.
      onFocus={() => onCurrent(hit.id)}
      className={cn(
        COLUMNS,
        "border-b px-3 py-3 last:border-b-0 hover:bg-muted/50",
        current && "bg-accent",
        selected && "bg-signal/5 shadow-[inset_3px_0_0_var(--signal)]",
      )}
    >
      <div role="cell" className="row-span-3 md:row-span-1">
        <label className="grid size-9 cursor-pointer place-items-center max-md:size-11">
          <input
            type="checkbox"
            className="size-5 accent-signal"
            aria-label={t("library.row.select", { name: hit.name })}
            checked={selected}
            onChange={() => onToggle(hit)}
          />
        </label>
      </div>
      <div role="cell" className="row-span-3 md:row-span-1">
        <button
          type="button"
          aria-label={t("library.row.preview", { name: hit.name })}
          onClick={(event) => onPreview(hit.id, event.currentTarget)}
          className="block w-full overflow-hidden rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
        </button>
      </div>
      <div role="rowheader" className={cn(NEXT_TO_NAME, "grid min-w-0 content-start gap-1")}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <Link
            {...(isSet
              ? { to: "/p/$project/sets/$set", params: { project: hit.projectSlug, set: hit.slug } }
              : {
                  to: "/p/$project/a/$asset",
                  params: { project: hit.projectSlug, asset: hit.slug },
                })}
            data-hit-name={hit.name}
            className="break-words font-semibold hover:underline"
          >
            {name}
          </Link>
          {projectName && (
            <Link
              to="/p/$project"
              params={{ project: hit.projectSlug }}
              className="text-muted-foreground text-xs hover:underline"
            >
              {projectName}
            </Link>
          )}
        </div>
        <HitDetails hit={hit} />
        <p className="mono flex flex-wrap gap-x-1.5 text-muted-foreground text-xs empty:hidden">
          {!isSet && <span>{t(`assets.type.${hit.type}`)}</span>}
          {!isSet && hit.matchedTerms && <span aria-hidden>·</span>}
          <MatchedIn hit={hit} />
        </p>
      </div>
      <div role="cell" className={NEXT_TO_NAME}>
        <StatusCell hit={hit} />
      </div>
      <div role="cell" className={cn(NEXT_TO_NAME, "text-muted-foreground text-xs md:text-sm")}>
        <time dateTime={hit.updatedAt} title={formatDateTime(hit.updatedAt, i18n.resolvedLanguage)}>
          {formatRelative(hit.updatedAt, i18n.resolvedLanguage)}
        </time>
      </div>
    </div>
  );
});

/**
 * Die Trefferliste als Tabelle (`role="table"`): Kästchen, Vorschau, Name mit Projekt, Beschreibung mit Fundstellen und Tags,
 * Status mit Version, Aktivität. Auf dem Handy eine Liste: Die Kopfzeile entfällt, Status und Aktivität stehen unter dem Namen.
 */
export function HitTable({
  hits,
  projectName,
  cursor,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: {
  hits: readonly SearchHit[];
  projectName?: (hit: SearchHit) => string | undefined;
  cursor: string | undefined;
  selected: ReadonlySet<string>;
  onCurrent: (id: string) => void;
  onToggle: (hit: SearchHit) => void;
  onPreview: (id: string, opener: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const heading = "font-semibold text-muted-foreground text-xs uppercase tracking-wide";
  return (
    <div
      role="table"
      aria-label={t("library.table.label")}
      className="overflow-hidden rounded-xl border"
    >
      <div role="row" className={cn(COLUMNS, "border-b bg-muted/40 px-3 py-2 max-md:hidden")}>
        <span role="columnheader">
          <span className="sr-only">{t("library.table.select")}</span>
        </span>
        <span role="columnheader">
          <span className="sr-only">{t("library.table.preview")}</span>
        </span>
        <span role="columnheader" className={heading}>
          {t("library.table.name")}
        </span>
        <span role="columnheader" className={heading}>
          {t("library.table.status")}
        </span>
        <span role="columnheader" className={heading}>
          {t("library.table.activity")}
        </span>
      </div>
      <div role="rowgroup">
        {hits.map((hit) => (
          <HitRow
            key={hit.id}
            hit={hit}
            projectName={projectName?.(hit)}
            current={hit.id === cursor}
            selected={selected.has(hit.id)}
            onCurrent={onCurrent}
            onToggle={onToggle}
            onPreview={onPreview}
          />
        ))}
      </div>
    </div>
  );
}
