import { useQuery } from "@tanstack/react-query";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, RepeatIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Button } from "@/components/ui/button";
import { formatDuration, playOneAtATime } from "@/lib/audio";
import { formatBytes } from "@/lib/format";
import { mainFile } from "@/lib/version-info";
import { FRAME_SECONDS } from "@/lib/video";

playOneAtATime();

/**
 * Video-Viewer der Detailseite (F-34): der Player des Browsers (`<video controls>`) mit der Hauptdatei aus der Quelle (gilt
 * so auch für die Gastseite), das Thumbnail der Version als Poster, Einzelbild-Schritte, „Schleife“, Format, Größe, Dauer
 * und Download. Kann der Browser die Datei nicht abspielen (`error` beim Laden), steht ein Hinweis über der Dateiinfo.
 */
export default function VideoViewer({ asset, version }: ViewerProps) {
  const { t, i18n } = useTranslation();
  const source = useAssetSource(asset, version);
  const renditions = useQuery(source.renditions());
  const file = mainFile(version);
  const [loop, setLoop] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<string>();
  const [player, setPlayer] = useState<HTMLVideoElement | null>(null);
  // Wie beim Audio-Viewer: Was vor dem Einhängen kam (Metadaten, Fehler), meldet React kein Ereignis mehr.
  const attach = useCallback((element: HTMLVideoElement | null) => {
    setPlayer(element);
    if (element?.error) setFailed(true);
    else if (element && element.readyState >= HTMLMediaElement.HAVE_METADATA) {
      setDuration(formatDuration(element.duration));
    }
  }, []);

  if (!file) return <FileInfoViewer asset={asset} version={version} />;
  if (failed) {
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-muted-foreground text-sm">
          {t("viewer.video.unsupported")}
        </p>
        <FileInfoViewer asset={asset} version={version} failed />
      </div>
    );
  }
  const url = source.fileUrl(file.path);
  const items = renditions.data?.items ?? [];
  const poster =
    items.find((item) => item.kind === "thumb-1024") ??
    items.find((item) => item.kind === "thumb-256");
  const facts = [file.mime, formatBytes(file.size, i18n.resolvedLanguage), duration].filter(
    Boolean,
  );

  function step(frames: number) {
    if (!player) return;
    player.pause();
    const end = Number.isFinite(player.duration) ? player.duration : Number.POSITIVE_INFINITY;
    player.currentTime = Math.min(end, Math.max(0, player.currentTime + frames * FRAME_SECONDS));
  }

  return (
    <section aria-label={t("viewer.video.label")} data-slot="video-viewer" className="grid gap-3">
      {/* biome-ignore lint/a11y/useMediaCaption: Videos aus Kiste haben keine Untertitel. */}
      <video
        ref={attach}
        controls
        playsInline
        preload="metadata"
        src={url}
        poster={poster ? source.renditionUrl(poster) : undefined}
        loop={loop}
        aria-label={t("viewer.video.player", { name: file.path })}
        className="max-h-[var(--stage-height,75vh)] w-full rounded-xl bg-black"
        onLoadedMetadata={(event) => setDuration(formatDuration(event.currentTarget.duration))}
        onDurationChange={(event) => setDuration(formatDuration(event.currentTarget.duration))}
        onError={() => setFailed(true)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t("viewer.video.frameBack")}
          title={t("viewer.video.frameBack")}
          onClick={() => step(-1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t("viewer.video.frameForward")}
          title={t("viewer.video.frameForward")}
          onClick={() => step(1)}
        >
          <ChevronRightIcon />
        </Button>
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
        <p className="min-w-0 break-all text-muted-foreground text-sm">
          {[file.path, ...facts].join(" · ")}
        </p>
      </div>
    </section>
  );
}
