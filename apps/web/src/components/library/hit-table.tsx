// biome-ignore-all lint/a11y/useSemanticElements: the table is built from grid elements with ARIA roles so it can become a list on phones (`display` on a `<table>` strips its semantics in some browsers).
// biome-ignore-all lint/a11y/useFocusableInteractive: rows and cells are structure here, not controls (no `grid`); what is inside them is operated.
import type { SearchHit } from "@quirkfish/kiste-api";
import { Link } from "@tanstack/react-router";
import { memo, useId } from "react";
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
import { BELOW_HEADING, GroupHeading } from "@/components/library/group-heading";
import { SetPick } from "@/components/sets/set-pick";
import { HitTime } from "@/components/time-stamp";
import { Badge } from "@/components/ui/badge";
import { useWide } from "@/lib/hooks";
import type { TimeGroup, TimeKind } from "@/lib/time-groups";
import { cn } from "@/lib/utils";

/**
 * The table's columns: checkbox, preview, name with description, creator, status and time. When the list is narrow
 * (on phones, or when the preview sits next to it), one column remains beside checkbox and preview: creator, status and
 * time move below the name (see `NEXT_TO_NAME`). The list's width counts (`@container` on the table), not the
 * page's: the six columns need about 56 rem before the name has enough room (`@4xl`).
 */
const COLUMNS =
  "grid grid-cols-[auto_5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 @4xl:grid-cols-[2.25rem_8rem_minmax(0,1fr)_9rem_10rem_10rem] @4xl:gap-x-4";
const COLUMN_COUNT = 6;
const NEXT_TO_NAME = "col-start-3 @4xl:col-start-auto";

/** Row status: for assets badge and version, for sets the "Candidate set" badge with a progress bar. */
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
      {/* The number of candidates is already shown as a badge; below it the pick, if there is one (ADR 0020). */}
      {isSet && <SetPick pick={hit.pick} decision={hit.decision} className="w-full" />}
    </div>
  );
}

type RowProps = {
  hit: SearchHit;
  /** Project name on the hit when the list spans several projects. */
  projectName?: string;
  /** Project colour for the crate before the name. */
  projectColor?: string | null;
  /** Which time the row shows. */
  timeKind: TimeKind;
  /** The cursor (see `HitPick`). */
  current: boolean;
  selected: boolean;
  onCurrent: (id: string) => void;
  onToggle: (hit: SearchHit) => void;
  /** Opens the preview; `opener` is the element focus returns to on close. */
  onPreview: (id: string, opener: HTMLElement) => void;
};

/**
 * A table row. With `memo`: in long lists (infinite scroll) loading more renders only the new rows, and moving the
 * cursor only the two affected ones.
 */
const HitRow = memo(function HitRow({
  hit,
  projectName,
  projectColor,
  timeKind,
  current,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: RowProps) {
  const { t } = useTranslation();
  const wide = useWide();
  const isSet = hit.kind === "candidate_set";
  const name = hit.highlights?.name ? <Highlight html={hit.highlights.name} /> : hit.name;
  // In the narrow list name, creator (if any), status and time are stacked; checkbox and preview span all these
  // lines.
  const span = hit.creator ? "row-span-4 @4xl:row-span-1" : "row-span-3 @4xl:row-span-1";
  return (
    <div
      role="row"
      data-hit-id={hit.id}
      aria-current={current || undefined}
      // Focusing an element in the row (Tab, click) makes it the cursor.
      onFocus={() => onCurrent(hit.id)}
      className={cn(
        COLUMNS,
        BELOW_HEADING,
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
        {/* On phones the name is a 44 px link above the project, which is plain text there (a second link in the row would be too small). */}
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
      {/* Without a creator (admin token) the cell stays empty in the wide list so the columns line up; in the narrow list it is omitted. */}
      <div
        role="cell"
        className={cn(NEXT_TO_NAME, "min-w-0 text-sm", !hit.creator && "@max-4xl:hidden")}
      >
        {hit.creator && <CreatorMark user={hit.creator} />}
      </div>
      <div role="cell" className={NEXT_TO_NAME}>
        <StatusCell hit={hit} />
      </div>
      <div role="cell" className={NEXT_TO_NAME}>
        <HitTime hit={hit} kind={timeKind} />
      </div>
    </div>
  );
});

/**
 * The hit list as a table (`role="table"`): checkbox, preview, name with project, description with snippets and tags,
 * creator, status with version (progress for sets), the time the list is sorted by. When narrow it is a list: the header
 * row is dropped, creator, status and time sit below the name. With `groups` (sorted by time) every group is a row group
 * under its heading; they hold the same hits in the same order.
 */
export function HitTable({
  hits,
  groups,
  timeKind,
  projectName,
  projectColor,
  cursor,
  selected,
  onCurrent,
  onToggle,
  onPreview,
}: {
  hits: readonly SearchHit[];
  groups?: readonly TimeGroup[];
  timeKind: TimeKind;
  projectName?: (hit: SearchHit) => string | undefined;
  projectColor?: (hit: SearchHit) => string | null | undefined;
  cursor: string | undefined;
  selected: ReadonlySet<string>;
  onCurrent: (id: string) => void;
  onToggle: (hit: SearchHit) => void;
  onPreview: (id: string, opener: HTMLElement) => void;
}) {
  const { t } = useTranslation();
  const headings = useId();
  const row = (hit: SearchHit) => (
    <HitRow
      key={hit.id}
      hit={hit}
      projectName={projectName?.(hit)}
      projectColor={projectColor?.(hit)}
      timeKind={timeKind}
      current={hit.id === cursor}
      selected={selected.has(hit.id)}
      onCurrent={onCurrent}
      onToggle={onToggle}
      onPreview={onPreview}
    />
  );
  const heading = "font-semibold text-muted-foreground text-xs uppercase tracking-wide";
  return (
    <div
      role="table"
      aria-label={t("library.table.label")}
      className="@container overflow-clip rounded-xl border"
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
          {t(`library.time.${timeKind}`)}
        </span>
      </div>
      {groups ? (
        groups.map((group) => {
          const id = `${headings}-${group.key}`;
          return (
            <div
              key={group.key}
              role="rowgroup"
              aria-labelledby={id}
              className="border-b last:border-b-0"
            >
              <GroupHeading
                group={group}
                id={id}
                columns={COLUMN_COUNT}
                className="border-b bg-secondary px-3 py-2"
              />
              {group.hits.map(row)}
            </div>
          );
        })
      ) : (
        <div role="rowgroup">{hits.map(row)}</div>
      )}
    </div>
  );
}
