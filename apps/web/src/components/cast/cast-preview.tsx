import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { blobUrl } from "@/api";
import { TYPE_ICONS } from "@/components/asset-badges";
import { mainOf, VersionWaveform } from "@/components/asset-card";
import { AudioPlayButton } from "@/components/audio-play-button";
import type { CastEntry } from "@/lib/cast";
import { cn } from "@/lib/utils";

/**
 * Preview of a cast row (also used by the pass): the thumbnail, for sound the current version's waveform with "Play",
 * otherwise (and while there is no thumbnail) the type icon. A waiting set without a target shows its first candidate;
 * nothing plays there: the candidates are in the expanded part.
 */
export function CastPreview({
  entry,
  className,
}: {
  entry: Pick<
    CastEntry,
    "assetId" | "kind" | "name" | "type" | "currentVersion" | "thumbnailSha256"
  >;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState<string>();
  const Icon = TYPE_ICONS[entry.type];
  const sha256 = entry.thumbnailSha256;
  const number = entry.kind === "candidate_set" ? 1 : entry.currentVersion;
  const playable = entry.kind === "asset" && entry.type === "audio" && number !== null;
  return (
    <div
      className={cn(
        "relative grid h-12 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-secondary text-muted-foreground ring-1 ring-foreground/10",
        className,
      )}
    >
      {sha256 && failed !== sha256 ? (
        <img
          src={blobUrl(sha256)}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(sha256)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Icon className="size-5" aria-hidden />
      )}
      {entry.type === "audio" && number !== null && (
        <VersionWaveform
          assetId={entry.assetId}
          number={number}
          thumbnail={sha256}
          className="inset-0 px-1 py-[20%]"
        />
      )}
      {playable && number !== null && (
        <AudioPlayButton
          name={entry.name}
          className="absolute inset-0 m-auto"
          src={async () => (await mainOf(queryClient, entry.assetId, number))?.url}
        />
      )}
    </div>
  );
}
