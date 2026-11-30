import type { SearchHit } from "@kiste/api";
import type { AssetType } from "@kiste/core";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, versionQuery } from "@/api";
import {
  CreatorMark,
  InGameTag,
  OpenCommentsBadge,
  StatusBadge,
  TYPE_ICONS,
} from "@/components/asset-badges";
import { AudioPlayButton } from "@/components/audio-play-button";
import { AudioWaveformOverlay, waveTarget } from "@/components/audio-waveform";
import { Crate } from "@/components/crate";
import { Highlight, plainText } from "@/components/highlight";
import { SpriteThumb } from "@/components/sprite/sprite-thumb";
import { Badge } from "@/components/ui/badge";
import { sessionSource } from "@/lib/asset-source";
import { useWide } from "@/lib/hooks";
import { hitSheet } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";
import { mainFile } from "@/lib/version-info";

/** Raster der Karten in der Liste und der Suche: zwei Spalten auf dem Handy, ab `sm` so viele, wie mit mindestens 11rem Breite passen. */
export const CARD_GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]";

/** Vorschaubild; solange es keins gibt (oder es nicht lädt), steht das Symbol des Typs da. */
export function Thumbnail({ sha256, type }: { sha256: string | null; type: AssetType }) {
  const [failed, setFailed] = useState(false);
  const Icon = TYPE_ICONS[type];
  return (
    <div className="relative grid aspect-4/3 place-items-center overflow-hidden bg-secondary text-muted-foreground">
      {sha256 && !failed ? (
        <img
          src={blobUrl(sha256)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          // `absolute`: In der `auto`-Zeile des Grids löst sich die Höhe `100 %` nicht auf, und das Bild ragte aus dem Kasten.
          className="absolute inset-0 size-full object-contain"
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

/** Die Felder, in denen ein Suchwort treffen kann, in der Reihenfolge, in der die Zeile sie nennt. */
const MATCH_FIELDS = ["name", "description", "tags", "prompt", "comments"] as const;

/** „Treffer in Beschreibung und Tags“: die Felder, in denen Suchwörter getroffen haben (`matchedTerms`); ohne Suche nichts. */
export function MatchedIn({ hit }: { hit: SearchHit }) {
  const { t, i18n } = useTranslation();
  const fields = MATCH_FIELDS.filter((field) => hit.matchedTerms?.[field]?.length);
  if (fields.length === 0) return null;
  const list = new Intl.ListFormat(i18n.resolvedLanguage, { type: "conjunction" }).format(
    fields.map((field) => t(`library.row.field.${field}`)),
  );
  return <span>{t("library.row.matches", { fields: list })}</span>;
}

/**
 * Beschreibung, Fundstellen im Treffer (Prompt, Kommentare) und seine Tags, wie sie Zeilen und Karten von Assets und Sets
 * teilen. Bei einer Suche zeigt die Beschreibung die Fundstelle, sonst den Anfang des Textes.
 */
export function HitDetails({ hit }: { hit: SearchHit }) {
  const { t } = useTranslation();
  const { highlights } = hit;
  const markedTags = tagHighlights(highlights?.tags);
  const description = highlights?.description ? (
    <Highlight html={highlights.description} />
  ) : (
    hit.description
  );
  return (
    <>
      {description && (
        <p className="line-clamp-2 break-words text-muted-foreground text-xs">{description}</p>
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
 * Auswahl und Cursor eines Treffers in der Bibliothek: Das Kästchen wählt ihn für die Auswahlleiste, der Cursor ist der
 * hervorgehobene, auf den die Tastenkürzel wirken. Ohne `onToggle` ist die Karte eine Karte, ohne Kästchen. Einzelne Werte
 * statt eines Objekts, damit `memo` greift: Ein Wechsel des Cursors rendert nur die beiden betroffenen Karten.
 */
export type HitPick = {
  selected?: boolean;
  current?: boolean;
  onToggle?: (hit: SearchHit) => void;
  onCurrent?: (id: string) => void;
};

/** Das Kästchen einer Kachel (links oben, über dem Link, der die Karte abdeckt). */
export function CardCheckbox({
  hit,
  selected,
  onToggle,
  onCurrent,
}: HitPick & { hit: SearchHit; onToggle: (hit: SearchHit) => void }) {
  const { t } = useTranslation();
  return (
    <label className="absolute top-1 left-1 z-10 grid size-9 cursor-pointer place-items-center rounded-lg bg-card/80 max-lg:size-11">
      <input
        type="checkbox"
        className="size-5 accent-signal"
        checked={selected}
        onChange={() => onToggle(hit)}
        onFocus={() => onCurrent?.(hit.id)}
      />
      <span className="sr-only">{t("library.row.select", { name: hit.name })}</span>
    </label>
  );
}

/**
 * Das Projekt auf einer Karte: am Rechner ein Link zur Projektseite (er liegt über dem Link, der die Karte abdeckt). Am Handy
 * (unter `lg`) ist es Text: Die Karte ist dort das Ziel, und ein zweiter Link in ihr wäre zu klein für einen Finger.
 */
export function ProjectLabel({
  hit,
  name,
  color,
}: {
  hit: SearchHit;
  name: string;
  /** Farbe des Projekts (ADR 0029): Die Kiste steht vor dem Namen. */
  color?: string | null;
}) {
  const wide = useWide();
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
      {color !== undefined && <Crate color={color} size="xs" />}
      {wide ? (
        <Link
          to="/p/$project"
          params={{ project: hit.projectSlug }}
          className="relative truncate hover:underline"
        >
          {name}
        </Link>
      ) : (
        <span className="truncate">{name}</span>
      )}
    </p>
  );
}

/** Rahmen einer Kachel: Der Cursor trägt einen Ring, die Auswahl die Signalfarbe. */
export const cardClass = ({ selected, current }: HitPick) =>
  cn(
    "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground",
    selected && "border-signal bg-signal/5",
    current && "ring-2 ring-signal ring-offset-2 ring-offset-card",
  );

/** Der Ersteller auf einer Karte: unter dem Namen, mit der Marke in der Größe der Karten; ohne Ersteller (Admin-Token) nichts. */
export function CardCreator({ hit }: { hit: SearchHit }) {
  if (!hit.creator) return null;
  return (
    <p className="flex min-w-0 text-muted-foreground text-xs">
      <CreatorMark user={hit.creator} size="md" />
    </p>
  );
}

/** Hat der Treffer etwas zum Abspielen auf der Karte? Ein Audio-Asset (kein Set) mit Version. */
const playable = (hit: SearchHit) =>
  hit.kind !== "candidate_set" && hit.type === "audio" && hit.currentVersion !== null;

/** Die Hauptdatei einer Version und ihre Adresse; holt die Version (aus dem Cache, wenn sie schon da ist). */
export async function mainOf(queryClient: QueryClient, assetId: string, number: number) {
  const version = await queryClient.fetchQuery(versionQuery(assetId, number));
  const file = mainFile(version);
  return file && { file, url: sessionSource(assetId, number).fileUrl(file.path) };
}

/**
 * Wellenform einer Audio-Version über ihrer Vorschau (Karte, Tabellenzeile, Besetzung). Die Version holt sie erst, wenn die
 * Vorschau ins Bild kommt; hat die Version ein Thumbnail, bleibt das stehen. Bei Sets ist `number` der Kandidat, den das
 * Thumbnail zeigt.
 */
export function VersionWaveform({
  assetId,
  number,
  thumbnail,
  className,
}: {
  assetId: string;
  number: number;
  thumbnail: string | null;
  className?: string;
}) {
  const queryClient = useQueryClient();
  return (
    <AudioWaveformOverlay
      thumbnail={thumbnail}
      id={`${assetId}/${number}`}
      className={className}
      resolve={async () => {
        const main = await mainOf(queryClient, assetId, number);
        return main && waveTarget(main.file, main.url);
      }}
    />
  );
}

/** „Abspielen/Pause“ auf der Karte eines Audio-Assets, dahinter die Wellenform. */
function HitPlayButton({ hit, onFocus }: { hit: SearchHit; onFocus: () => void }) {
  const queryClient = useQueryClient();
  const number = hit.currentVersion ?? 0;
  return (
    <>
      <VersionWaveform assetId={hit.id} number={number} thumbnail={hit.thumbnailSha256} />
      <AudioPlayButton
        name={hit.name}
        className="absolute inset-0 m-auto"
        onFocus={onFocus}
        src={async () => (await mainOf(queryClient, hit.id, number))?.url}
      />
    </>
  );
}

/** Das Sprite-Sheet der aktuellen Version über dem Thumbnail, wenn sie eins ist (`SpriteThumb`). */
function HitSprite({ hit }: { hit: SearchHit }) {
  const sheet = hitSheet(hit);
  if (!sheet || hit.currentVersion === null) return null;
  return (
    <SpriteThumb
      sheet={sheet}
      assetId={hit.id}
      number={hit.currentVersion}
      fallbackSha256={hit.thumbnailSha256}
    />
  );
}

/**
 * Karte eines Assets in der Liste: Vorschau, Name, Ersteller, Typ, Status der aktuellen Version, die Zahl offener
 * Kommentare, Tags und bei einer Suche die Fundstellen. `projectName` zeigt das Projekt an, wenn die Liste mehrere Projekte
 * umfasst.
 * Mit `memo`: Bei langen Listen (endloses Scrollen) rendert ein neues Nachladen nur die neuen Karten.
 */
export const AssetCard = memo(function AssetCard({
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
      {playable(hit) ? (
        <div className="relative">
          <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
          <HitPlayButton hit={hit} onFocus={() => pick.onCurrent?.(hit.id)} />
        </div>
      ) : (
        <Thumbnail sha256={hit.thumbnailSha256} type={hit.type} />
      )}
      <HitSprite hit={hit} />
      {pick.onToggle && <CardCheckbox hit={hit} {...pick} onToggle={pick.onToggle} />}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3">
        <h2 className="line-clamp-2 break-words font-medium text-sm">
          {/* Der Link deckt per ::after die ganze Karte ab; Projektlink und Tags liegen darüber. */}
          <Link
            to="/p/$project/a/$asset"
            params={{ project: hit.projectSlug, asset: hit.slug }}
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
          <Badge>{t(`assets.type.${hit.type}`)}</Badge>
          {hit.status && <StatusBadge status={hit.status} />}
          <InGameTag usage={hit.usage} currentVersion={hit.currentVersion} />
          {hit.archivedAt && <Badge>{t("assets.archived")}</Badge>}
          {hit.openComments > 0 && <OpenCommentsBadge count={hit.openComments} />}
        </div>
        <HitDetails hit={hit} />
        <p className="text-muted-foreground text-xs empty:hidden">
          <MatchedIn hit={hit} />
        </p>
      </div>
    </li>
  );
});
