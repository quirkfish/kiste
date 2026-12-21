import type { SearchHit } from "@quirkfish/kiste-api";
import { Link } from "@tanstack/react-router";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { OpenCommentsBadge, SetBadge } from "@/components/asset-badges";
import {
  CardCheckbox,
  CardCreator,
  cardClass,
  HitDetails,
  type HitPick,
  type HitPlace,
  MatchedIn,
  ProjectLabel,
  Thumbnail,
  VersionWaveform,
} from "@/components/asset-card";
import { Highlight } from "@/components/highlight";
import { SetPick } from "@/components/sets/set-pick";
import { HitTime } from "@/components/time-stamp";
import { Badge } from "@/components/ui/badge";

/**
 * Card of a candidate set as a search hit: preview of the newest candidate, name (the link covers the whole card and
 * leads to the set's page), the time (`timeKind`), the creator (that of the first candidate), the "Candidate set" badge with the number of
 * candidates, the number of open comments, the pick (ADR 0020) and the matches (any candidate's prompt finds the set).
 * Sets have no status or type.
 */
export const SetHitCard = memo(function SetHitCard({
  hit,
  projectName,
  projectColor,
  timeKind = "created",
  grouped,
  ...pick
}: {
  hit: SearchHit;
  projectName?: string;
  projectColor?: string | null;
} & HitPlace &
  HitPick) {
  const { t } = useTranslation();
  const { highlights } = hit;
  const Name = grouped ? "h3" : "h2";

  return (
    <li data-hit-id={hit.id} className={cardClass(pick)} aria-current={pick.current || undefined}>
      <div className="relative">
        <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
        {hit.type === "audio" && hit.currentVersion !== null && (
          <VersionWaveform
            assetId={hit.id}
            number={hit.currentVersion}
            thumbnail={hit.thumbnailSha256}
          />
        )}
      </div>
      {pick.onToggle && <CardCheckbox hit={hit} {...pick} onToggle={pick.onToggle} />}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <Name className="line-clamp-2 break-words font-medium text-sm">
          {/* The link covers the whole card via ::after; the project link sits above it. */}
          <Link
            to="/p/$project/sets/$set"
            params={{ project: hit.projectSlug, set: hit.slug }}
            data-hit-name={hit.name}
            onFocus={() => pick.onCurrent?.(hit.id)}
            className="after:absolute after:inset-0 hover:underline"
          >
            {highlights?.name ? <Highlight html={highlights.name} /> : hit.name}
          </Link>
        </Name>
        <HitTime hit={hit} kind={timeKind} />
        {projectName && <ProjectLabel hit={hit} name={projectName} color={projectColor} />}
        <CardCreator hit={hit} />
        <div className="flex flex-wrap gap-1">
          <SetBadge />
          {/* Candidate numbers have no gaps, so the newest one is the count. */}
          {hit.currentVersion !== null && (
            <Badge>{t("sets.count", { count: hit.currentVersion })}</Badge>
          )}
          {hit.archivedAt && <Badge>{t("assets.archived")}</Badge>}
          {hit.openComments > 0 && <OpenCommentsBadge count={hit.openComments} />}
        </div>
        <SetPick pick={hit.pick} decision={hit.decision} />
        <HitDetails hit={hit} />
        <p className="text-muted-foreground text-xs empty:hidden">
          <MatchedIn hit={hit} />
        </p>
      </div>
    </li>
  );
});
