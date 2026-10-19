import type { Candidate, CandidateSet } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, candidateSetPreviewQuery, SET_PREVIEW_SIZE } from "@/api";
import { CommentAuthor } from "@/components/comments/comment-author";
import { SetProgress } from "@/components/sets/set-progress";
import { formatDateTime } from "@/lib/format";

/** Eine Zelle der Vorschau; ohne Thumbnail (oder wenn es nicht lädt) bleibt sie eine ruhige Fläche. */
function PreviewCell({ sha256 }: { sha256?: string | null }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="aspect-square bg-muted">
      {sha256 && !failed && (
        <img
          src={blobUrl(sha256)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      )}
    </div>
  );
}

/** Die ersten Kandidaten als Streifen aus gleich großen Zellen; fehlende sind leer. */
function PreviewStrip({ candidates }: { candidates: readonly Candidate[] }) {
  return (
    <div className="grid grid-cols-4 gap-px bg-border">
      {Array.from({ length: SET_PREVIEW_SIZE }, (_, i) => (
        <PreviewCell
          key={candidates[i]?.id ?? `empty-${i}`}
          sha256={candidates[i]?.thumbnailSha256}
        />
      ))}
    </div>
  );
}

/**
 * Karte eines Sets in der Liste des Projekts: Vorschau der ersten Kandidaten, Name (der Link deckt die ganze Karte ab und
 * führt zum Kontaktabzug), Anzahl, Fortschritt der Sichtung und der Ersteller. Die Vorschau lädt die Karte selbst; bis sie
 * da ist, steht der Rest schon da.
 */
export function SetCard({ set }: { set: CandidateSet }) {
  const { t, i18n } = useTranslation();
  const preview = useQuery(candidateSetPreviewQuery(set.id));
  const candidates = preview.data?.candidates ?? [];
  const first = candidates[0];

  return (
    <li className="relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground">
      <PreviewStrip candidates={candidates} />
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
        <p className="text-sm">{t("sets.count", { count: set.counts.total })}</p>
        <SetProgress counts={set.counts} />
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
          {first && (
            <>
              <span className="sr-only">{t("sets.createdBy")}</span>
              <CommentAuthor author={first.creator} />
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
