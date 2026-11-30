import { LoaderIcon, PauseIcon, PlayIcon, VolumeXIcon } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { playOneAtATime } from "@/lib/audio";
import { cn } from "@/lib/utils";

playOneAtATime();

/**
 * „Abspielen/Pause“ für eine Audio-Kachel ohne Vorschaubild (Kontaktabzug, Bibliothek; F-35): ein runder Knopf über der
 * Kachel und ein unsichtbares `<audio>`, das erst beim ersten Abspielen lädt. Es läuft immer nur eine Wiedergabe der Seite
 * (`playOneAtATime`). Der Klick geht nicht an die Kachel (sie öffnet sich nicht, wählt nichts aus); Enter und Leertaste
 * auf dem Knopf gehören ihm, nicht den Kürzeln der Seite.
 *
 * `src` ist die Adresse der Datei oder eine Funktion, die sie erst beim ersten Abspielen holt (die Bibliothek kennt nur die
 * Versionsnummer, nicht den Dateinamen). Kommt keine Adresse oder kann der Browser die Datei nicht abspielen, ist der Knopf
 * gesperrt und sagt es.
 */
export function AudioPlayButton({
  src,
  name,
  className,
  onFocus,
}: {
  src: string | (() => Promise<string | undefined>);
  /** Was abgespielt wird, für den Namen des Knopfes („Kandidat 3 abspielen“). */
  name: string;
  className?: string;
  onFocus?: () => void;
}) {
  const { t } = useTranslation();
  const audio = useRef<HTMLAudioElement>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "failed">("idle");
  // Nach dem Entfernen läuft nichts weiter (der Browser hält ein entferntes Element ohnehin an).
  useEffect(() => {
    const element = audio.current;
    return () => element?.pause();
  }, []);

  async function toggle(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const element = audio.current;
    if (!element || state === "failed") return;
    if (!element.paused) {
      element.pause();
      return;
    }
    setState("loading");
    try {
      if (!element.getAttribute("src")) {
        const url = typeof src === "string" ? src : await src();
        if (!url) throw new Error("no audio file");
        element.src = url;
      }
      await element.play();
      setState(element.paused ? "idle" : "playing");
    } catch (error) {
      // Ein Abbruch durch `pause()` (eine andere Wiedergabe startet, bevor diese lief) ist kein Fehler.
      if (error instanceof DOMException && error.name === "AbortError") setState("idle");
      else setState("failed");
    }
  }

  const playing = state === "playing";
  const label = t(
    state === "failed"
      ? "viewer.audio.failed"
      : playing
        ? "viewer.audio.pause"
        : "viewer.audio.play",
    { name },
  );
  const Icon =
    state === "failed"
      ? VolumeXIcon
      : state === "loading"
        ? LoaderIcon
        : playing
          ? PauseIcon
          : PlayIcon;
  return (
    <>
      <button
        type="button"
        data-audio-toggle
        aria-label={label}
        title={label}
        disabled={state === "failed"}
        onClick={toggle}
        onFocus={onFocus}
        className={cn(
          "z-10 grid size-11 place-items-center rounded-full border bg-background/90 text-foreground shadow-sm outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
          playing && "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
          className,
        )}
      >
        <Icon className={cn("size-5", state === "loading" && "animate-spin")} aria-hidden />
      </button>
      {/* Ohne `controls` unsichtbar; `preload="none"`: Erst der Klick lädt die Datei. */}
      {/* biome-ignore lint/a11y/useMediaCaption: Klänge aus Kiste haben keine Untertitel; bedient wird über den Knopf. */}
      <audio
        ref={audio}
        preload="none"
        src={typeof src === "string" ? src : undefined}
        onPlaying={() => setState("playing")}
        onPlay={() => setState((old) => (old === "idle" ? "loading" : old))}
        onPause={() => setState((old) => (old === "failed" ? old : "idle"))}
        onEnded={() => setState("idle")}
        onError={() => setState("failed")}
      />
    </>
  );
}
