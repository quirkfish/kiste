import { LoaderIcon, PauseIcon, PlayIcon, VolumeXIcon } from "lucide-react";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { playOneAtATime } from "@/lib/audio";
import { cn } from "@/lib/utils";

playOneAtATime();

/**
 * "Play/Pause" for an audio tile without a preview image (contact sheet, library; F-35): a round button over the tile
 * and an invisible `<audio>` that only loads on first play. Only one playback runs per page at a time
 * (`playOneAtATime`). The click does not reach the tile (it does not open or select anything); Enter and Space on the
 * button belong to it, not to the page shortcuts.
 *
 * `src` is the file URL or a function that fetches it on first play (the library only knows the version number, not
 * the file name). If no URL arrives or the browser cannot play the file, the button is disabled and says so.
 */
export function AudioPlayButton({
  src,
  name,
  className,
  onFocus,
}: {
  src: string | (() => Promise<string | undefined>);
  /** What is played, for the button's name ("Play candidate 3"). */
  name: string;
  className?: string;
  onFocus?: () => void;
}) {
  const { t } = useTranslation();
  const audio = useRef<HTMLAudioElement>(null);
  const [state, setState] = useState<"idle" | "loading" | "playing" | "failed">("idle");
  // After unmount nothing keeps playing (the browser pauses a removed element anyway).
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
      // An abort by `pause()` (another playback starts before this one ran) is not an error.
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
      {/* Invisible without `controls`; `preload="none"`: only the click loads the file. */}
      {/* biome-ignore lint/a11y/useMediaCaption: sounds in Kiste have no captions; it is operated through the button. */}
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
