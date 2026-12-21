import type { AssetType } from "@kiste/core";
import type { SearchHit } from "@quirkfish/kiste-api";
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
import { BELOW_HEADING } from "@/components/library/group-heading";
import { SpriteThumb } from "@/components/sprite/sprite-thumb";
import { HitTime } from "@/components/time-stamp";
import { Badge } from "@/components/ui/badge";
import { sessionSource } from "@/lib/asset-source";
import { useWide } from "@/lib/hooks";
import { hitSheet } from "@/lib/sprite-sheet";
import type { TimeKind } from "@/lib/time-groups";
import { cn } from "@/lib/utils";
import { mainFile } from "@/lib/version-info";

/** Grid of cards in the list and search: two columns on phones, from `sm` as many as fit at a minimum width of 11rem. */
export const CARD_GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]";

/** Preview image; while there is none (or it fails to load), the type icon is shown. */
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
          // `absolute`: in the grid's `auto` row a height of `100 %` does not resolve, and the image overflowed the box.
          className="absolute inset-0 size-full object-contain"
        />
      ) : (
        <Icon className="size-10" aria-hidden />
      )}
    </div>
  );
}

/** Tags of the hit; the server's match snippet covers all tags together, separated by spaces. */
function tagHighlights(html: string | undefined) {
  return new Map((html?.split(" ") ?? []).map((tag) => [plainText(tag), tag]));
}

/** The fields a search term can match, in the order the row names them. */
const MATCH_FIELDS = ["name", "description", "tags", "prompt", "comments"] as const;

/** "Matches in description and tags": the fields that search terms matched (`matchedTerms`); nothing without a search. */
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
 * Description, matches in the hit (prompt, comments) and its tags, shared by asset and set rows and cards. During a
 * search the description shows the match, otherwise the start of the text.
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
 * Selection and cursor of a hit in the library: the checkbox selects it for the selection bar, the cursor is the
 * highlighted hit the shortcuts act on. Without `onToggle` the card is just a card, without a checkbox. Separate values
 * instead of an object so `memo` works: moving the cursor re-renders only the two affected cards.
 */
export type HitPick = {
  selected?: boolean;
  current?: boolean;
  onToggle?: (hit: SearchHit) => void;
  onCurrent?: (id: string) => void;
};

/** What a tile takes from its list: which time it shows, and whether it lies under a group heading (`h2`). */
export type HitPlace = { timeKind?: TimeKind; grouped?: boolean };

/** The checkbox of a tile (top left, above the link that covers the card). */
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
 * The project on a card: on desktop a link to the project page (above the link that covers the card). On phones (below
 * `lg`) it is text: the card is the target there, and a second link inside it would be too small for a finger.
 */
export function ProjectLabel({
  hit,
  name,
  color,
}: {
  hit: SearchHit;
  name: string;
  /** Project colour (ADR 0029): the crate comes before the name. */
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

/** Frame of a tile: the cursor gets a ring, the selection the signal colour. */
export const cardClass = ({ selected, current }: HitPick) =>
  cn(
    "relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground",
    BELOW_HEADING,
    selected && "border-signal bg-signal/5",
    current && "ring-2 ring-signal ring-offset-2 ring-offset-card",
  );

/** The creator on a card: below the name, with the card-sized badge; nothing without a creator (admin token). */
export function CardCreator({ hit }: { hit: SearchHit }) {
  if (!hit.creator) return null;
  return (
    <p className="flex min-w-0 text-muted-foreground text-xs">
      <CreatorMark user={hit.creator} size="md" />
    </p>
  );
}

/** Does the hit have something to play on the card? An audio asset (not a set) with a version. */
const playable = (hit: SearchHit) =>
  hit.kind !== "candidate_set" && hit.type === "audio" && hit.currentVersion !== null;

/** The main file of a version and its URL; fetches the version (from the cache if it is already there). */
export async function mainOf(queryClient: QueryClient, assetId: string, number: number) {
  const version = await queryClient.fetchQuery(versionQuery(assetId, number));
  const file = mainFile(version);
  return file && { file, url: sessionSource(assetId, number).fileUrl(file.path) };
}

/**
 * Waveform of an audio version over its preview (card, table row, cast). The version is fetched only once the preview
 * scrolls into view; if the version has a thumbnail, that stays. For sets, `number` is the candidate the thumbnail
 * shows.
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

/** "Play/Pause" on an audio asset's card, with the waveform behind it. */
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

/** The sprite sheet of the current version over the thumbnail, if it is one (`SpriteThumb`). */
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
 * Card of an asset in the list: preview, name, time (`timeKind`), creator, type, status of the current version, number of open comments,
 * tags and, during a search, the matches. `projectName` shows the project when the list spans several projects.
 * Uses `memo`: in long lists (infinite scrolling), loading more renders only the new cards.
 */
export const AssetCard = memo(function AssetCard({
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
        <Name className="line-clamp-2 break-words font-medium text-sm">
          {/* The link covers the whole card via ::after; project link and tags sit above it. */}
          <Link
            to="/p/$project/a/$asset"
            params={{ project: hit.projectSlug, asset: hit.slug }}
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
