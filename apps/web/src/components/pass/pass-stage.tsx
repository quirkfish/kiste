import { useQuery } from "@tanstack/react-query";
import { AudioLinesIcon, PauseIcon, PlayIcon } from "lucide-react";
import { type RefObject, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { candidateSetQuery, versionsQuery } from "@/api";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { Viewer, type ViewerAsset, type ViewerVersion } from "@/components/asset-detail/viewer";
import { STAGE_FIT, STAGE_SIZE, StageSkeleton } from "@/components/asset-detail/viewer-ui";
import { usePeaks, useProgress, WaveformCanvas, waveTarget } from "@/components/audio-waveform";
import { Stage } from "@/components/ui/stage";
import { sessionSource } from "@/lib/asset-source";
import { playOneAtATime } from "@/lib/audio";
import type { CastEntry } from "@/lib/cast";
import { cn } from "@/lib/utils";
import { mainFile, viewableImage } from "@/lib/version-info";

playOneAtATime();

/** What can be heard in the pass: "Before" (`compareVersion`), the current version or a run candidate (number). */
export type PassVariant = "old" | "current" | number;

/**
 * What a variant shows, for the viewers: a version of the asset from `versionsQuery` or a candidate from the set of the
 * current version's run (its files live under the set's ID); `undefined` while loading or if it does not exist.
 */
function useVariantView(
  entry: CastEntry,
  variant: PassVariant,
): { asset: ViewerAsset & { id: string }; version: ViewerVersion } | undefined {
  const versions = useQuery(versionsQuery(entry.assetId));
  const run = entry.currentRun;
  const set = useQuery({
    ...candidateSetQuery(run?.id ?? ""),
    enabled: typeof variant === "number" && run !== null,
  });
  const asset = (id: string) => ({ id, name: entry.name, type: entry.type });
  if (typeof variant === "number") {
    const candidate = set.data?.candidates.find((c) => c.number === variant);
    return run && candidate ? { asset: asset(run.id), version: candidate } : undefined;
  }
  const number = variant === "old" ? entry.compareVersion : entry.currentVersion;
  const version = versions.data?.find((v) => v.number === number);
  return version ? { asset: asset(entry.assetId), version } : undefined;
}

/** A variant's main file with URL (for audio); `undefined` while loading or if it does not exist. */
function useVariantFile(entry: CastEntry, variant: PassVariant) {
  const view = useVariantView(entry, variant);
  const file = view && mainFile(view.version);
  if (!view || !file) return undefined;
  const url = sessionSource(view.asset.id, view.version.number).fileUrl(file.path);
  return { url, wave: waveTarget(file, url) };
}

/**
 * The pass's large waveform (ADR 0025: "audio with a waveform that plays immediately"): a full-width button that plays
 * or pauses the selected variant (`onToggle`), the played part coloured, behind it an invisible `<audio>` (`audio`).
 * Every increment of `playToken` plays the variant, even if its file is still on its way; 0 plays nothing (without a
 * gesture on the page the browser would refuse anyway). If it refuses nonetheless, the button stays "Play" without a
 * message; if the file cannot be loaded, a short hint below the button says so.
 */
export function AudioStage({
  entry,
  variant,
  variantLabel,
  playToken,
  audio,
  onToggle,
}: {
  entry: CastEntry;
  variant: PassVariant;
  /** The variant's name for the button ("Before · v2", "#3"). */
  variantLabel: string;
  playToken: number;
  audio: RefObject<HTMLAudioElement | null>;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const target = useVariantFile(entry, variant);
  const peaks = usePeaks(target?.wave.key, () => target?.wave, target !== undefined);
  const [element, setElement] = useState<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const progress = useProgress(element);
  const attach = useCallback(
    (node: HTMLAudioElement | null) => {
      audio.current = node;
      setElement(node);
    },
    [audio],
  );
  const url = target?.url;
  // The file that could not be loaded (error on the `<audio>` or a format the browser cannot play).
  const [failedUrl, setFailedUrl] = useState<string>();
  const failed = url !== undefined && failedUrl === url;
  useEffect(() => {
    if (playToken === 0 || !url || !element) return;
    // Without a gesture on the page (`NotAllowedError`) or when another playback interrupts (`AbortError`) the browser
    // refuses: the button stays, without a message. The hint only reports a file it cannot play.
    element.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotSupportedError") setFailedUrl(url);
    });
  }, [playToken, url, element]);

  const Icon = playing ? PauseIcon : PlayIcon;
  const label = t(playing ? "pass.pause" : "pass.play", { variant: variantLabel });
  return (
    <div className="grid gap-2">
      <Stage asChild>
        <button
          type="button"
          data-audio-toggle
          data-slot="pass-wave"
          data-playing={playing ? "" : undefined}
          aria-label={label}
          title={label}
          onClick={onToggle}
          className={cn(
            // On desktop as tall as the pass leaves room for (`--stage-height`, `useStageFit`), between 9 and 24 rem.
            STAGE_FIT,
            "grid h-28 w-full place-items-center text-muted-foreground transition-colors hover:bg-accent lg:h-[clamp(9rem,var(--stage-height,24rem),24rem)]",
            playing && "border-signal text-foreground",
          )}
        >
          {peaks ? (
            // A canvas does not stretch with `inset`: the frame sets the size.
            <span className="absolute inset-4">
              <WaveformCanvas peaks={peaks} progress={progress} className="size-full" />
            </span>
          ) : (
            <AudioLinesIcon className="size-12" aria-hidden />
          )}
          <span className="relative grid size-11 place-items-center rounded-full border bg-secondary/90 text-foreground shadow-sm">
            <Icon className="size-5" aria-hidden />
          </span>
        </button>
      </Stage>
      {failed && (
        <p role="alert" className="text-muted-foreground text-sm">
          {t("pass.loadFailed")}
        </p>
      )}
      {/* Invisible without `controls`; operated via the button and the keys. */}
      {/* biome-ignore lint/a11y/useMediaCaption: sounds in Kiste have no captions. */}
      <audio
        ref={attach}
        data-slot="pass-audio"
        data-variant={String(variant)}
        preload="metadata"
        src={url}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailedUrl(url)}
      />
    </div>
  );
}

/**
 * The large view for image, 3D, video, text and everything else (ADR 0025, section 4): the asset page's viewer for the
 * selected variant, i.e. the current version, "Before" or a candidate. With `slider` (an image with "Before") the slider
 * (F-13) shows instead, with "Before" on the left and the current version on the right, as long as both are images the
 * browser can display; otherwise "Before" alone. A video only plays when started (Space or its player).
 */
export function ViewStage({
  entry,
  variant,
  slider,
}: {
  entry: CastEntry;
  variant: PassVariant;
  slider: boolean;
}) {
  const versions = useQuery(versionsQuery(entry.assetId));
  const view = useVariantView(entry, variant);
  const a = versions.data?.find((v) => v.number === entry.compareVersion);
  const b = versions.data?.find((v) => v.number === entry.currentVersion);
  if (slider && a && b && viewableImage(a) && viewableImage(b)) {
    return (
      <CompareSlider
        key={`${a.id}/${b.id}`}
        asset={{ id: entry.assetId, name: entry.name }}
        a={a}
        b={b}
      />
    );
  }
  if (!view) return <StageSkeleton size={STAGE_SIZE} />;
  return <Viewer asset={view.asset} version={view.version} />;
}
