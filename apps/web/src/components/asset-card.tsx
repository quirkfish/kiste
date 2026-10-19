import type { SearchHit } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl } from "@/api";
import { StatusBadge, TYPE_ICONS } from "@/components/asset-badges";
import { Highlight, plainText } from "@/components/highlight";
import { Badge } from "@/components/ui/badge";

/** Raster der Karten in der Liste und der Suche: zwei Spalten auf dem Handy, ab `sm` so viele, wie mit mindestens 11rem Breite passen. */
export const CARD_GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]";

/** Vorschaubild; solange es keins gibt (oder es nicht lädt), steht das Symbol des Typs da. */
export function Thumbnail({ sha256, type }: { sha256: string | null; type: AssetType }) {
  const [failed, setFailed] = useState(false);
  const Icon = TYPE_ICONS[type];
  return (
    <div className="grid aspect-4/3 place-items-center overflow-hidden bg-muted text-muted-foreground">
      {sha256 && !failed ? (
        <img
          src={blobUrl(sha256)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-contain"
        />
      ) : (
        <Icon className="size-10" aria-hidden />
      )}
    </div>
  );
}

/** Tags des Treffers; die Fundstelle des Servers gilt für alle Tags zusammen, getrennt durch Leerzeichen. */
function tagHighlights(html: string | undefined) {
  return new Map((html?.split(" ") ?? []).map((tag) => [plainText(tag), tag]));
}

/** Fundstellen im Treffer (Beschreibung, Prompt, Kommentare) und seine Tags, wie sie Karten von Assets und Sets teilen. */
export function HitDetails({ hit }: { hit: SearchHit }) {
  const { t } = useTranslation();
  const { highlights } = hit;
  const markedTags = tagHighlights(highlights?.tags);
  return (
    <>
      {highlights?.description && (
        <p className="line-clamp-2 break-words text-muted-foreground text-xs">
          <Highlight html={highlights.description} />
        </p>
      )}
      {highlights?.prompt && (
        <p className="line-clamp-2 break-words text-muted-foreground text-xs">
          <span className="font-medium">{t("assets.prompt")}: </span>
          <Highlight html={highlights.prompt} />
        </p>
      )}
      {highlights?.comments && (
        <p className="line-clamp-2 break-words text-muted-foreground text-xs">
          <span className="font-medium">{t("assets.comment")}: </span>
          <Highlight html={highlights.comments} />
        </p>
      )}
      {hit.tags.length > 0 && (
        <ul className="mt-auto flex flex-wrap gap-1 pt-1" aria-label={t("assets.tags")}>
          {hit.tags.map((tag) => {
            const marked = markedTags.get(tag);
            return (
              <li key={tag}>
                <Badge className="font-mono">{marked ? <Highlight html={marked} /> : tag}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/**
 * Karte eines Assets in der Liste: Vorschau, Name, Typ, Status der aktuellen Version, die Zahl offener Kommentare,
 * Tags und bei einer Suche die Fundstellen. `projectName` zeigt das Projekt an, wenn die Liste mehrere Projekte umfasst.
 * Mit `memo`: Bei langen Listen (endloses Scrollen) rendert ein neues Nachladen nur die neuen Karten.
 */
export const AssetCard = memo(function AssetCard({
  hit,
  projectName,
}: {
  hit: SearchHit;
  projectName?: string;
}) {
  const { t } = useTranslation();
  const { highlights } = hit;

  return (
    <li className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <h2 className="line-clamp-2 break-words font-medium text-sm">
          {/* Der Link deckt per ::after die ganze Karte ab; Projektlink und Tags liegen darüber. */}
          <Link
            to="/p/$project/a/$asset"
            params={{ project: hit.projectSlug, asset: hit.slug }}
            className="after:absolute after:inset-0 hover:underline"
          >
            {highlights?.name ? <Highlight html={highlights.name} /> : hit.name}
          </Link>
        </h2>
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
          <Badge>{t(`assets.type.${hit.type}`)}</Badge>
          {hit.status && <StatusBadge status={hit.status} />}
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
});
