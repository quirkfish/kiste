import { useQuery } from "@tanstack/react-query";
import { AudioLinesIcon, DownloadIcon, RepeatIcon } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { usePeaks, WaveformCanvas, waveTarget } from "@/components/audio-waveform";
import { Button } from "@/components/ui/button";
import type { AssetSource, SourceFile } from "@/lib/asset-source";
import { canPlayAudio, formatDuration, playOneAtATime } from "@/lib/audio";
import { formatBytes } from "@/lib/format";
import { mainFile } from "@/lib/version-info";

playOneAtATime();

/**
 * Audio-Viewer der Detailseite (F-35): der Player des Browsers (`<audio controls>`) mit der Hauptdatei aus der Quelle (gilt
 * so auch für die Gastseite), ein Schalter „Schleife“, Format, Größe und Dauer, der Download. Kann der Browser das Format
 * nicht (`canPlayType` leer oder ein Fehler beim Laden), steht statt eines toten Players ein Hinweis über der Dateiinfo.
 * Es läuft immer nur eine Wiedergabe der Seite (`playOneAtATime`). Über dem Player die Wellenform (`PlayerWaveform`).
 */
export default function AudioViewer({ asset, version }: ViewerProps) {
  const { t, i18n } = useTranslation();
  const source = useAssetSource(asset, version);
  const file = mainFile(version);
  const [loop, setLoop] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<string>();
  const [player, setPlayer] = useState<HTMLAudioElement | null>(null);
  // Der Browser lädt die Metadaten, sobald das Element seine Adresse hat, also schon vor dem Einhängen; was bis dahin kam
  // (Dauer, Fehler), meldet React kein Ereignis mehr. Darum beim Einhängen nachsehen.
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
    <section
      aria-label={t("viewer.audio.label")}
      data-slot="audio-viewer"
      className="grid gap-4 rounded-xl border bg-muted/40 p-4 sm:p-6"
    >
      <div className="flex min-w-0 items-center gap-3">
        <AudioLinesIcon className="size-8 shrink-0 text-muted-foreground" aria-hidden />
        <div className="grid min-w-0 gap-0.5">
          <p className="break-all font-medium">{file.path}</p>
          <p className="text-muted-foreground text-sm">{facts.join(" · ")}</p>
        </div>
      </div>
      <PlayerWaveform source={source} file={file} url={url} player={player} />
      {/* biome-ignore lint/a11y/useMediaCaption: Klänge aus Kiste haben keine Untertitel. */}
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
  );
}

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Wie weit `player` ist (0 … 1). Während der Wiedergabe jedes Bild (flüssig), bei `prefers-reduced-motion` nur mit
 * `timeupdate` (einige Male je Sekunde).
 */
function useProgress(player: HTMLAudioElement | null): number {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!player) return;
    let frame = 0;
    const update = () => {
      const { currentTime, duration } = player;
      setProgress(Number.isFinite(duration) && duration > 0 ? currentTime / duration : 0);
    };
    const tick = () => {
      update();
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      if (!reducedMotion() && !frame) frame = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      update();
    };
    const events = ["timeupdate", "seeked", "durationchange", "loadedmetadata"] as const;
    for (const name of events) player.addEventListener(name, update);
    player.addEventListener("playing", start);
    player.addEventListener("pause", stop);
    player.addEventListener("ended", stop);
    update();
    return () => {
      cancelAnimationFrame(frame);
      for (const name of events) player.removeEventListener(name, update);
      player.removeEventListener("playing", start);
      player.removeEventListener("pause", stop);
      player.removeEventListener("ended", stop);
    };
  }, [player]);
  return progress;
}

/**
 * Die Wellenform über die volle Breite des Players: das Gespielte eingefärbt, ein Klick (Tippen) springt an die Stelle.
 * Liefert die Version ein Thumbnail (`thumb-1024`/`thumb-256`, z. B. ein Spektrogramm vom Agenten), steht das an ihrer
 * Stelle, mit dem Fortschritt als Tönung. Ohne beides (Datei zu groß, nicht dekodierbar) fehlt der Streifen. Rein für die
 * Maus und das Auge (`aria-hidden`): Bedienbar per Tastatur und Screenreader bleibt der Player des Browsers.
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
  // Erst wenn klar ist, dass kein Thumbnail kommt: sonst lüde die Datei für nichts.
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
    // Nur eine Abkürzung für Maus und Finger (`aria-hidden`); per Tastatur spult der Player daneben.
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
