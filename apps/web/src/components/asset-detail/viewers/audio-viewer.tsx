import { AudioLinesIcon, DownloadIcon, RepeatIcon } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAssetSource } from "@/components/asset-detail/asset-source-context";
import type { ViewerProps } from "@/components/asset-detail/viewer";
import FileInfoViewer from "@/components/asset-detail/viewers/file-info-viewer";
import { Button } from "@/components/ui/button";
import { canPlayAudio, formatDuration, playOneAtATime } from "@/lib/audio";
import { formatBytes } from "@/lib/format";
import { mainFile } from "@/lib/version-info";

playOneAtATime();

/**
 * Audio-Viewer der Detailseite (F-35): der Player des Browsers (`<audio controls>`) mit der Hauptdatei aus der Quelle (gilt
 * so auch für die Gastseite), ein Schalter „Schleife“, Format, Größe und Dauer, der Download. Kann der Browser das Format
 * nicht (`canPlayType` leer oder ein Fehler beim Laden), steht statt eines toten Players ein Hinweis über der Dateiinfo.
 * Es läuft immer nur eine Wiedergabe der Seite (`playOneAtATime`). Waveform und Zeitmarken folgen getrennt.
 */
export default function AudioViewer({ asset, version }: ViewerProps) {
  const { t, i18n } = useTranslation();
  const source = useAssetSource(asset, version);
  const file = mainFile(version);
  const [loop, setLoop] = useState(false);
  const [failed, setFailed] = useState(false);
  const [duration, setDuration] = useState<string>();
  // Der Browser lädt die Metadaten, sobald das Element seine Adresse hat, also schon vor dem Einhängen; was bis dahin kam
  // (Dauer, Fehler), meldet React kein Ereignis mehr. Darum beim Einhängen nachsehen.
  const attach = useCallback((element: HTMLAudioElement | null) => {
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
