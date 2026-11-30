import type { SearchHit } from "@kiste/api";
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
  MatchedIn,
  ProjectLabel,
  Thumbnail,
  VersionWaveform,
} from "@/components/asset-card";
import { Highlight } from "@/components/highlight";
import { SetPick } from "@/components/sets/set-pick";
import { Badge } from "@/components/ui/badge";

/**
 * Karte eines Kandidaten-Sets als Suchtreffer: Vorschau des neuesten Kandidaten, Name (der Link deckt die ganze Karte ab und
 * führt zur Seite des Sets), der Ersteller (der des ersten Kandidaten), die Marke „Kandidaten-Set“ mit der Zahl der
 * Kandidaten, die Zahl offener Kommentare, die Wahl (ADR 0020) und die Fundstellen (der Prompt eines beliebigen Kandidaten findet das Set). Status und Typ
 * gibt es bei einem Set nicht.
 */
export const SetHitCard = memo(function SetHitCard({
  hit,
  projectName,
  projectColor,
  ...pick
}: {
  hit: SearchHit;
  projectName?: string;
  projectColor?: string | null;
} & HitPick) {
  const { t } = useTranslation();
  const { highlights } = hit;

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
        <h2 className="line-clamp-2 break-words font-medium text-sm">
          {/* Der Link deckt per ::after die ganze Karte ab; der Projektlink liegt darüber. */}
          <Link
            to="/p/$project/sets/$set"
            params={{ project: hit.projectSlug, set: hit.slug }}
            data-hit-name={hit.name}
            onFocus={() => pick.onCurrent?.(hit.id)}
            className="after:absolute after:inset-0 hover:underline"
          >
            {highlights?.name ? <Highlight html={highlights.name} /> : hit.name}
          </Link>
        </h2>
        {projectName && <ProjectLabel hit={hit} name={projectName} color={projectColor} />}
        <CardCreator hit={hit} />
        <div className="flex flex-wrap gap-1">
          <SetBadge />
          {/* Die Nummern der Kandidaten zählen lückenlos, die neueste ist also die Anzahl. */}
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
