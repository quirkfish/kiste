import type { SearchHit } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import {
  AudioLinesIcon,
  BoxIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  type LucideIcon,
  VideoIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl } from "@/api";
import { Highlight, plainText } from "@/components/highlight";
import { Badge } from "@/components/ui/badge";

const TYPE_ICONS: Record<AssetType, LucideIcon> = {
  image: ImageIcon,
  model: BoxIcon,
  video: VideoIcon,
  audio: AudioLinesIcon,
  text: FileTextIcon,
  other: FileIcon,
};

const STATUS_STYLES: Record<NonNullable<SearchHit["status"]>, string> = {
  draft: "",
  review: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200",
  approved: "bg-green-100 text-green-900 dark:bg-green-500/20 dark:text-green-200",
  rejected: "bg-red-100 text-red-900 dark:bg-red-500/20 dark:text-red-200",
};

/** Vorschaubild; solange es keins gibt (oder es nicht lädt), steht das Symbol des Typs da. */
function Thumbnail({ sha256, type }: { sha256: string | null; type: AssetType }) {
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

/**
 * Karte eines Assets in der Liste: Vorschau, Name, Typ, Status der aktuellen Version, Tags und bei einer
 * Suche die Fundstellen. `projectName` zeigt das Projekt an, wenn die Liste mehrere Projekte umfasst.
 */
export function AssetCard({ hit, projectName }: { hit: SearchHit; projectName?: string }) {
  const { t } = useTranslation();
  const { highlights } = hit;
  const markedTags = tagHighlights(highlights?.tags);

  return (
    <li className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <h2 className="line-clamp-2 break-words font-medium text-sm">
          {highlights?.name ? <Highlight html={highlights.name} /> : hit.name}
        </h2>
        {projectName && (
          <p className="truncate text-muted-foreground text-xs">
            <Link
              to="/p/$project"
              params={{ project: hit.projectSlug }}
              className="hover:underline"
            >
              {projectName}
            </Link>
          </p>
        )}
        <div className="flex flex-wrap gap-1">
          <Badge>{t(`assets.type.${hit.type}`)}</Badge>
          {hit.status && (
            <Badge className={cn(STATUS_STYLES[hit.status])}>
              {t(`assets.status.${hit.status}`)}
            </Badge>
          )}
          {hit.archivedAt && <Badge>{t("assets.archived")}</Badge>}
        </div>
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
      </div>
    </li>
  );
}
