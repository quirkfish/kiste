import { useQuery } from "@tanstack/react-query";
import { AudioLinesIcon, DownloadIcon, RepeatIcon } from "lucide-react";
import { type MouseEvent, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePeaks, useProgress, WaveformCanvas, waveTarget } from "@/components/audio-waveform";
import { Button } from "@/components/ui/button";
import { Stage } from "@/components/ui/stage";
import type { AssetSource, SourceFile } from "@/lib/asset-source";
import { canPlayAudio, formatDuration, playOneAtATime } from "@/lib/audio";
import { formatBytes } from "@/lib/format";
import { mainFile } from "@/lib/version-info";

playOneAtATime();

/**
 * Audio viewer of the detail page (F-35): the browser's player (`<audio controls>`) with the main file from the source
 * (so it also works for the guest page), a "Loop" toggle, format, size and duration, the download. If the browser cannot
 * play the format (`canPlayType` empty or a load error), a notice above the file info replaces a dead player.
 * Only one playback runs per page at a time (`playOneAtATime`). Above the player the waveform (`PlayerWaveform`).
 */
export default function AudioViewer({ asset, version }: ViewerProps) {
  const { t, i18n } = useTranslation();
  const source = useAssetSource(asset, version);
  const file = mainFile(version);
  const [loop, setLoop] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<string>();
  const [player, setPlayer] = useState<HTMLAudioElement | null>(null);
  // The browser loads the metadata as soon as the element has its URL, i.e. before mounting; for what arrived until
  // then (duration, error) React fires no more events. So check on mount.
  const attach = useCallback((element: HTMLAudioElement | null) => {
    setPlayer(element);
    if (element?.error) setFailed(true);
    else if (element && element.readyState >= HTMLMediaElement.HAVE_METADATA) {
      setDuration(formatDuration(element.duration));
    }
  }, []);

  if (!file) return <FileInfoViewer asset={asset} version={version} />;
  if (failed || !canPlayAudio(file)) {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-muted-foreground text-sm">
          {t("viewer.audio.unsupported")}
        </p>
        <FileInfoViewer asset={asset} version={version} failed />
      </div>
    );
  }
  const url = source.fileUrl(file.path);
  const facts = [file.mime, formatBytes(file.size, i18n.resolvedLanguage), duration].filter(
    Boolean,
  );
  return (
    <Stage asChild>
      <section
        aria-label={t("viewer.audio.label")}
        data-slot="audio-viewer"
        className="grid gap-4 p-4 sm:p-6"
      >
        <div className="flex min-w-0 items-center gap-3">
          <AudioLinesIcon className="size-8 shrink-0 text-muted-foreground" aria-hidden />
          <div className="grid min-w-0 gap-0.5">
            <p className="break-all font-medium">{file.path}</p>
            <p className="text-muted-foreground text-sm">{facts.join(" · ")}</p>
          </div>
        </div>
        <PlayerWaveform source={source} file={file} url={url} player={player} />
        {/* biome-ignore lint/a11y/useMediaCaption: sounds in Kiste have no captions. */}
        <audio
          ref={attach}
          controls
          preload="metadata"
          src={url}
          loop={loop}
          aria-label={t("viewer.audio.player", { name: file.path })}
          className="w-full"
          onLoadedMetadata={(event) => setDuration(formatDuration(event.currentTarget.duration))}
          onDurationChange={(event) => setDuration(formatDuration(event.currentTarget.duration))}
          onError={() => setFailed(true)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant={loop ? "default" : "outline"}
            aria-pressed={loop}
            className="max-lg:h-11"
            onClick={() => setLoop(!loop)}
          >
            <RepeatIcon />
            {t("viewer.audio.loop")}
          </Button>
          <Button asChild variant="outline" className="max-lg:h-11">
            <a href={url} download>
              <DownloadIcon />
              {t("assetDetail.download")}
            </a>
          </Button>
        </div>
      </section>
    </Stage>
  );
}

/**
 * The waveform across the full width of the player: the played part colored, a click (tap) jumps to that position.
 * If the version has a thumbnail (`thumb-1024`/`thumb-256`, e.g. a spectrogram from the agent), that takes its place,
 * with the progress as a tint. Without either (file too large, not decodable) the strip is missing. Purely for mouse
 * and eye (`aria-hidden`): the browser's player remains operable by keyboard and screen reader.
 */
function PlayerWaveform({
  source,
  file,
  url,
  player,
}: {
  source: AssetSource;
  file: SourceFile;
  url: string;
  player: HTMLAudioElement | null;
}) {
  const renditions = useQuery(source.renditions());
  const items = renditions.data?.items ?? [];
  const image =
    items.find((item) => item.kind === "thumb-1024") ??
    items.find((item) => item.kind === "thumb-256");
  const target = waveTarget(file, url);
  // Only once it is clear that no thumbnail is coming: otherwise the file would load for nothing.
  const peaks = usePeaks(target.key, () => target, !renditions.isPending && !image);
  const progress = useProgress(player);
  if (!image && !peaks) return null;

  function seek(event: MouseEvent<HTMLDivElement>) {
    if (!player) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const { duration } = player;
    if (width <= 0 || !Number.isFinite(duration)) return;
    const at = Math.min(1, Math.max(0, (event.clientX - left) / width));
    player.currentTime = at * duration;
  }

  return (
    // Only a shortcut for mouse and finger (`aria-hidden`); with the keyboard, the player next to it seeks.
    <div
      aria-hidden
      data-slot="audio-waveform-player"
      onClick={seek}
      className="relative h-20 cursor-pointer overflow-hidden rounded-lg sm:h-24"
    >
      {image ? (
        <>
          <img
            src={source.renditionUrl(image)}
            alt=""
            className="size-full object-contain"
            decoding="async"
          />
          <div
            className="absolute inset-y-0 left-0 bg-signal/20"
            style={{ width: `${progress * 100}%` }}
          />
        </>
      ) : (
        peaks && <WaveformCanvas peaks={peaks} progress={progress} className="size-full" />
      )}
    </div>
  );
}
