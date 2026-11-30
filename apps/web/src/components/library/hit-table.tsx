// biome-ignore-all lint/a11y/useSemanticElements: Die Tabelle besteht aus Raster-Elementen mit ARIA-Rollen, damit sie auf dem Handy zur Liste werden kann (`display` von `<table>` nimmt ihr in manchen Browsern die Semantik).
// biome-ignore-all lint/a11y/useFocusableInteractive: Zeilen und Zellen sind hier Struktur, keine Bedienelemente (kein `grid`); bedient wird, was darin steht.
import type { SearchHit } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import {
  CreatorMark,
  InGameTag,
  OpenCommentsBadge,
  SetBadge,
  StatusBadge,
} from "@/components/asset-badges";
import { HitDetails, MatchedIn, Thumbnail, VersionWaveform } from "@/components/asset-card";
import { Crate } from "@/components/crate";
import { Highlight } from "@/components/highlight";
import { SetPick } from "@/components/sets/set-pick";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, formatRelative } from "@/lib/format";
import { useWide } from "@/lib/hooks";
import { cn } from "@/lib/utils";

/**
 * Die Spalten der Tabelle: Kästchen, Vorschau, Name mit Beschreibung, Ersteller, Status und Aktivität. Ist die Liste schmal
 * (auf dem Handy, oder wenn die Vorschau daneben steht), bleibt eine Spalte neben Kästchen und Vorschau: Ersteller, Status
 * und Aktivität rücken unter den Namen (siehe `NEXT_TO_NAME`). Maßgeblich ist die Breite der Liste (`@container` an der
 * Tabelle), nicht die der Seite: Die sechs Spalten brauchen etwa 56 rem, ehe der Name genug Platz hat (`@4xl`).
 */
const COLUMNS =
  "grid grid-cols-[auto_5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 @4xl:grid-cols-[2.25rem_8rem_minmax(0,1fr)_10rem_11rem_6rem] @4xl:gap-x-4";
const NEXT_TO_NAME = "col-start-3 @4xl:col-start-auto";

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
            <InGameTag usage={hit.usage} currentVersion={hit.currentVersion} />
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
      {/* Die Zahl der Kandidaten steht schon als Marke; darunter die Wahl, wenn es eine gibt (ADR 0020). */}
      {isSet && <SetPick pick={hit.pick} decision={hit.decision} className="w-full" />}
    </div>
  );
}

type RowProps = {
  hit: SearchHit;
  /** Name des Projekts am Treffer, wenn die Liste mehrere Projekte umfasst. */
  projectName?: string;
  /** Farbe des Projekts für die Kiste vor dem Namen. */
  projectColor?: string | null;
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
  projectColor,
  current,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: RowProps) {
  const { t, i18n } = useTranslation();
  const wide = useWide();
  const isSet = hit.kind === "candidate_set";
  const name = hit.highlights?.name ? <Highlight html={hit.highlights.name} /> : hit.name;
  // In der schmalen Liste stehen Name, Ersteller (wenn es einen gibt), Status und Aktivität untereinander; Kästchen und
  // Vorschau gehen über alle diese Zeilen.
  const span = hit.creator ? "row-span-4 @4xl:row-span-1" : "row-span-3 @4xl:row-span-1";
  return (
    <div
      role="row"
      data-hit-id={hit.id}
      aria-current={current || undefined}
      // Der Fokus eines Elements der Zeile (Tab, Klick) macht sie zum Cursor.
      onFocus={() => onCurrent(hit.id)}
      className={cn(
        COLUMNS,
        "border-b px-3 py-3 last:border-b-0 hover:bg-accent",
        current && "bg-accent",
        selected && "bg-signal/5 shadow-[inset_3px_0_0_var(--signal)]",
      )}
    >
      <div role="cell" className={span}>
        <label className="grid size-9 cursor-pointer place-items-center max-lg:size-11">
          <input
            type="checkbox"
            className="size-5 accent-signal"
            aria-label={t("library.row.select", { name: hit.name })}
            checked={selected}
            onChange={() => onToggle(hit)}
          />
        </label>
      </div>
      <div role="cell" className={span}>
        <button
          type="button"
          aria-label={t("library.row.preview", { name: hit.name })}
          onClick={(event) => onPreview(hit.id, event.currentTarget)}
          className="relative block w-full overflow-hidden rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
          {hit.type === "audio" && hit.currentVersion !== null && (
            <VersionWaveform
              assetId={hit.id}
              number={hit.currentVersion}
              thumbnail={hit.thumbnailSha256}
              className="inset-0 px-1 py-[15%]"
            />
          )}
        </button>
      </div>
      <div role="rowheader" className={cn(NEXT_TO_NAME, "grid min-w-0 content-start gap-1")}>
        {/* Am Handy steht der Name als Link von 44 px über dem Projekt, das dort nur Text ist (ein zweiter Link in der Zeile wäre zu klein). */}
        <div className="flex flex-wrap items-baseline gap-x-2 max-lg:flex-col max-lg:items-start max-lg:gap-0">
          <Link
            {...(isSet
              ? { to: "/p/$project/sets/$set", params: { project: hit.projectSlug, set: hit.slug } }
              : {
                  to: "/p/$project/a/$asset",
                  params: { project: hit.projectSlug, asset: hit.slug },
                })}
            data-hit-name={hit.name}
            className="break-words font-semibold hover:underline max-lg:flex max-lg:min-h-11 max-lg:items-center"
          >
            {name}
          </Link>
          {projectName && (
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
              {projectColor !== undefined && <Crate color={projectColor} size="xs" />}
              {wide ? (
                <Link
                  to="/p/$project"
                  params={{ project: hit.projectSlug }}
                  className="hover:underline"
                >
                  {projectName}
                </Link>
              ) : (
                projectName
              )}
            </span>
          )}
        </div>
        <HitDetails hit={hit} />
        <p className="mono flex flex-wrap gap-x-1.5 text-muted-foreground text-xs empty:hidden">
          {!isSet && <span>{t(`assets.type.${hit.type}`)}</span>}
          {!isSet && hit.matchedTerms && <span aria-hidden>·</span>}
          <MatchedIn hit={hit} />
        </p>
      </div>
      {/* Ohne Ersteller (Admin-Token) bleibt die Zelle in der breiten Liste leer, damit die Spalten stehen; in der schmalen entfällt sie. */}
      <div
        role="cell"
        className={cn(NEXT_TO_NAME, "min-w-0 text-sm", !hit.creator && "@max-4xl:hidden")}
      >
        {hit.creator && <CreatorMark user={hit.creator} />}
      </div>
      <div role="cell" className={NEXT_TO_NAME}>
        <StatusCell hit={hit} />
      </div>
      <div role="cell" className={cn(NEXT_TO_NAME, "text-muted-foreground text-xs @4xl:text-sm")}>
        <time dateTime={hit.updatedAt} title={formatDateTime(hit.updatedAt, i18n.resolvedLanguage)}>
          {formatRelative(hit.updatedAt, i18n.resolvedLanguage)}
        </time>
      </div>
    </div>
  );
});

/**
 * Die Trefferliste als Tabelle (`role="table"`): Kästchen, Vorschau, Name mit Projekt, Beschreibung mit Fundstellen und Tags,
 * Ersteller, Status mit Version (bei Sets der Fortschritt), Aktivität. Ist die Liste schmal, ist sie eine Liste: Die
 * Kopfzeile entfällt, Ersteller, Status und Aktivität stehen unter dem Namen.
 */
export function HitTable({
  hits,
  projectName,
  projectColor,
  cursor,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: {
  hits: readonly SearchHit[];
  projectName?: (hit: SearchHit) => string | undefined;
  projectColor?: (hit: SearchHit) => string | null | undefined;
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
      className="@container overflow-hidden rounded-xl border"
    >
      <div role="row" className={cn(COLUMNS, "border-b bg-secondary/40 px-3 py-2 @max-4xl:hidden")}>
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
          {t("library.table.creator")}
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
            projectColor={projectColor?.(hit)}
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
