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

/** Was im Durchgang zu hören ist: „Bisher“ (`compareVersion`), die aktuelle Version oder ein Kandidat des Laufs (Nummer). */
export type PassVariant = "old" | "current" | number;

/**
 * Was eine Variante zeigt, für die Viewer: eine Version des Assets aus `versionsQuery` oder ein Kandidat aus dem Set des
 * Laufs der aktuellen Version (dessen Dateien liegen unter der ID des Sets); `undefined`, solange sie lädt oder es sie nicht
 * gibt.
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

/** Die Hauptdatei einer Variante mit Adresse (für den Ton); `undefined`, solange sie lädt oder es sie nicht gibt. */
function useVariantFile(entry: CastEntry, variant: PassVariant) {
  const view = useVariantView(entry, variant);
  const file = view && mainFile(view.version);
  if (!view || !file) return undefined;
  const url = sessionSource(view.asset.id, view.version.number).fileUrl(file.path);
  return { url, wave: waveTarget(file, url) };
}

/**
 * Die große Wellenform des Durchgangs (ADR 0025: „Ton mit Wellenform, der sofort spielt“): ein Knopf über die volle Breite,
 * der die gewählte Variante abspielt oder anhält (`onToggle`), das Gespielte eingefärbt, dahinter ein unsichtbares
 * `<audio>` (`audio`). Jede Erhöhung von `playToken` spielt die Variante ab, auch wenn ihre Datei erst noch kommt; 0 spielt
 * nichts (ohne Geste auf der Seite verweigerte der Browser es ohnehin). Verweigert er es doch, bleibt der Knopf
 * „Abspielen“, ohne Meldung; lässt sich die Datei nicht laden, sagt es ein kurzer Hinweis unter dem Knopf.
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
  /** Name der Variante für den Knopf („Bisher · v2“, „#3“). */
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
  // Die Datei, die sich nicht laden ließ (Fehler am `<audio>` oder ein Format, das der Browser nicht kann).
  const [failedUrl, setFailedUrl] = useState<string>();
  const failed = url !== undefined && failedUrl === url;
  useEffect(() => {
    if (playToken === 0 || !url || !element) return;
    // Ohne Geste der Seite (`NotAllowedError`) oder wenn eine andere Wiedergabe dazwischenkommt (`AbortError`), lehnt der
    // Browser ab: Der Knopf bleibt, ohne Meldung. Nur eine Datei, die er nicht abspielen kann, sagt der Hinweis.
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
            // Am Rechner so hoch, wie der Durchgang Platz lässt (`--stage-height`, `useStageFit`), zwischen 9 und 24 rem.
            STAGE_FIT,
            "grid h-28 w-full place-items-center text-muted-foreground transition-colors hover:bg-accent lg:h-[clamp(9rem,var(--stage-height,24rem),24rem)]",
            playing && "border-signal text-foreground",
          )}
        >
          {peaks ? (
            // Ein Canvas dehnt sich mit `inset` nicht: Der Rahmen gibt die Größe vor.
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
      {/* Ohne `controls` unsichtbar; bedient wird über den Knopf und die Tasten. */}
      {/* biome-ignore lint/a11y/useMediaCaption: Klänge aus Kiste haben keine Untertitel. */}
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
 * Die große Ansicht für Bild, 3D, Video, Text und alles Übrige (ADR 0025, Abschnitt 4, #353): der Viewer der Seite des
 * Assets für die gewählte Variante, also die aktuelle Version, „Bisher“ oder einen Kandidaten. Mit `slider` (ein Bild mit
 * „Bisher“) steht statt dessen der Schieberegler (F-13) mit „Bisher“ links und der aktuellen Version rechts, solange beide
 * Bilder sind, die der Browser zeigt; sonst „Bisher“ allein. Ein Video spielt nur, wenn man es startet (Leertaste oder sein
 * Player).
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
