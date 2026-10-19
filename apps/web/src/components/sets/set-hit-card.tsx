import type { SearchHit } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { LayoutGridIcon, MessageSquareIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { HitDetails, Thumbnail } from "@/components/asset-card";
import { Highlight } from "@/components/highlight";
import { Badge } from "@/components/ui/badge";

/**
 * Karte eines Kandidaten-Sets als Suchtreffer: Vorschau des neuesten Kandidaten, Name (der Link deckt die ganze Karte ab und
 * führt zum Kontaktabzug), die Marke „Kandidaten-Set“ mit der Zahl der Kandidaten, die Zahl offener Kommentare und die
 * Fundstellen (der Prompt eines beliebigen Kandidaten findet das Set). Status und Typ gibt es bei einem Set nicht.
 */
export function SetHitCard({
  hit,
  projectName,
  heading: Heading = "h2",
}: {
  hit: SearchHit;
  projectName?: string;
  /** Ebene der Überschrift mit dem Namen: unter der Überschrift einer Zeile über den Treffern eine tiefer. */
  heading?: "h2" | "h3";
}) {
  const { t } = useTranslation();
  const { highlights } = hit;

  return (
    <li className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <Heading className="line-clamp-2 break-words font-medium text-sm">
          {/* Der Link deckt per ::after die ganze Karte ab; der Projektlink liegt darüber. */}
          <Link
            to="/p/$project/sets/$set"
            params={{ project: hit.projectSlug, set: hit.slug }}
            className="after:absolute after:inset-0 hover:underline"
          >
            {highlights?.name ? <Highlight html={highlights.name} /> : hit.name}
          </Link>
        </Heading>
        {projectName && (
          <p className="truncate text-muted-foreground text-xs">
            <Link
              to="/p/$project"
              params={{ project: hit.projectSlug }}
              className="relative hover:underline"
            >
              {projectName}
            </Link>
          </p>
        )}
        <div className="flex flex-wrap gap-1">
          <Badge className="gap-1 bg-violet-100 text-violet-900 dark:bg-violet-500/20 dark:text-violet-200">
            <LayoutGridIcon className="size-3" aria-hidden />
            {t("sets.kind")}
          </Badge>
          {/* Die Nummern der Kandidaten zählen lückenlos, die neueste ist also die Anzahl. */}
          {hit.currentVersion !== null && (
            <Badge>{t("sets.count", { count: hit.currentVersion })}</Badge>
          )}
          {hit.archivedAt && <Badge>{t("assets.archived")}</Badge>}
          {hit.openComments > 0 && (
            <Badge className="gap-1 bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200">
              <MessageSquareIcon className="size-3" aria-hidden />
              {t("assets.openComments", { count: hit.openComments })}
            </Badge>
          )}
        </div>
        <HitDetails hit={hit} />
      </div>
    </li>
  );
}
