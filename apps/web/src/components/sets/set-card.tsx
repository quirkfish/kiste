import type { CandidateSet } from "@kiste/api";
import { SET_PREVIEW_SIZE } from "@kiste/core";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl } from "@/api";
import { CommentAuthor } from "@/components/comments/comment-author";
import { SetPick } from "@/components/sets/set-pick";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";

/** Eine Zelle der Vorschau; ohne Thumbnail (oder wenn es nicht lädt) bleibt sie eine ruhige Fläche. */
function PreviewCell({ sha256 }: { sha256?: string }) {
  // Der Ladefehler gehört zu diesem Thumbnail: Rückt ein anderes an die Stelle, versucht die Zelle es neu.
  const [failed, setFailed] = useState<string>();
  return (
    <div className="aspect-square bg-muted">
      {sha256 && failed !== sha256 && (
        <img
          src={blobUrl(sha256)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(sha256)}
          className="size-full object-cover"
        />
      )}
    </div>
  );
}

/** Die Thumbnails der ersten Kandidaten als Streifen aus gleich großen Zellen; fehlende sind leer. */
function PreviewStrip({ sha256s }: { sha256s: readonly string[] }) {
  return (
    <div className="grid grid-cols-4 gap-px bg-border">
      {Array.from({ length: SET_PREVIEW_SIZE }, (_, i) => (
        // Die Zellen sind feste Plätze; zwei gleiche Bilder haben dasselbe Thumbnail, es taugt nicht als Schlüssel.
        // biome-ignore lint/suspicious/noArrayIndexKey: feste Plätze
        <PreviewCell key={i} sha256={sha256s[i]} />
      ))}
    </div>
  );
}

/**
 * Karte eines Sets in der Liste des Projekts: Vorschau der ersten Kandidaten, Name (der Link deckt die ganze Karte ab und
 * führt zur Seite des Sets), Anzahl, offene Kommentare, die Wahl (ADR 0020) und der Ersteller. Vorschau und Ersteller
 * liefert die Liste selbst (`previewSha256s`, `creator`), die Karte stellt keine eigene Anfrage.
 */
export function SetCard({ set }: { set: CandidateSet }) {
  const { t, i18n } = useTranslation();

  return (
    <li className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <PreviewStrip sha256s={set.previewSha256s} />
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <h2 className="line-clamp-2 break-words font-medium text-sm">
          <Link
            to="/p/$project/sets/$set"
            params={{ project: set.projectSlug, set: set.slug }}
            className="after:absolute after:inset-0 hover:underline"
          >
            {set.name}
          </Link>
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm">{t("sets.count", { count: set.counts.total })}</p>
          {set.openComments > 0 && (
            <Badge className="gap-1 bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200">
              <MessageSquareIcon className="size-3" aria-hidden />
              {t("assets.openComments", { count: set.openComments })}
            </Badge>
          )}
        </div>
        <SetPick pick={set.pick} decision={set.decision?.kind ?? null} />
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
          {/* Ohne Ersteller (`null`) war es das Admin-Token; ohne Kandidaten gibt es noch keinen. */}
          {set.counts.total > 0 && (
            <>
              <span className="sr-only">{t("sets.createdBy")}</span>
              <CommentAuthor author={set.creator} />
            </>
          )}
          <time dateTime={set.createdAt}>
            {formatDateTime(set.createdAt, i18n.resolvedLanguage)}
          </time>
        </p>
      </div>
    </li>
  );
}
