import { type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  cachedPeaks,
  drawWaveform,
  loadPeaks,
  type Peaks,
  WAVEFORM_MAX_BYTES,
} from "@/lib/waveform";

/** The file whose waveform is shown: cache key (`sha256`, otherwise the URL), URL and size. */
export type WaveTarget = { key: string; url: string; size: number };

/** A file of the version as a `WaveTarget`; without `sha256` (guest source) the URL is the key. */
export function waveTarget(file: { sha256?: string; size: number }, url: string): WaveTarget {
  return { key: file.sha256 ?? url, url, size: file.size };
}

/** Is `ref` visible (IntersectionObserver)? Once visible, it stays `true`. Without an observer it counts as visible. */
export function useSeen(ref: RefObject<Element | null>, enabled = true): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || seen || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled, seen]);
  return seen;
}

/**
 * The file's peaks as soon as `active` holds: `resolve` returns the file (or fetches it first, e.g. the version of a
 * library card); `id` determines when to reload. Files above `WAVEFORM_MAX_BYTES` and errors yield no peaks. Unmounting
 * aborts the load.
 */
export function usePeaks(
  id: string | undefined,
  resolve: () => WaveTarget | undefined | Promise<WaveTarget | undefined>,
  active: boolean,
): Peaks | undefined {
  const [result, setResult] = useState<{ id: string; peaks: Peaks }>();
  const latest = useRef(resolve);
  latest.current = resolve;
  useEffect(() => {
    // Without Web Audio (old browsers, jsdom) there is no waveform; then nothing is fetched either.
    if (!active || id === undefined || typeof OfflineAudioContext === "undefined") return;
    const controller = new AbortController();
    void (async () => {
      const target = await latest.current();
      if (!target || controller.signal.aborted || target.size > WAVEFORM_MAX_BYTES) return;
      const known = cachedPeaks(target.key);
      const peaks =
        known !== undefined ? known : await loadPeaks(target.key, target.url, controller.signal);
      if (peaks && !controller.signal.aborted) setResult({ id, peaks });
    })().catch(() => {});
    return () => controller.abort();
  }, [id, active]);
  return result && result.id === id ? result.peaks : undefined;
}

const reducedMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * How far `player` is (0 … 1). During playback every frame (smooth), with `prefers-reduced-motion` only on
 * `timeupdate` (a few times per second).
 */
export function useProgress(player: HTMLAudioElement | null): number {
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

/** Changes on every theme switch (class `dark` on the document): then the canvas redraws. */
function useTheme(): string {
  const [theme, setTheme] = useState(() => document.documentElement.className);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.className));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * The drawn waveform (purely decorative, `aria-hidden`; it is operated through the button or player). Colors from the
 * theme: muted text, the played part (`progress`, 0 … 1) in the signal color; on the stage both white (`--wave`,
 * `--wave-played`). Redraws when size, theme or progress change.
 */
export function WaveformCanvas({
  peaks,
  progress,
  className,
}: {
  peaks: Peaks;
  progress?: number;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useTheme();
  const [size, setSize] = useState(0);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setSize(element.clientWidth * 10000 + element.clientHeight),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme and size change the canvas colors and pixels without appearing in the effect
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const style = getComputedStyle(element);
    // On the stage it sets `--wave` and `--wave-played` (white, ADR 0029); in the shell text and signal apply.
    const token = (...names: string[]) =>
      names.map((name) => style.getPropertyValue(name).trim()).find(Boolean);
    drawWaveform(element, peaks, {
      color: token("--wave", "--muted-foreground") || "#888888",
      played: token("--wave-played", "--signal") || "#2a4bef",
      progress,
    });
    element.dataset.waveform = "drawn";
  }, [peaks, progress, theme, size]);
  return <canvas ref={canvas} aria-hidden data-waveform className={cn("block", className)} />;
}

/**
 * Waveform of an audio tile (contact sheet, library card) above the thumbnail and below the play button. The parent
 * element is positioned; clicks pass through to the tile. If the version has a thumbnail (`thumb-256`, e.g. a
 * spectrogram from the agent), the tile shows that and nothing is drawn here. The file only loads once the tile scrolls
 * into view; until then and without a waveform (too large, error) the thumbnail with the type icon remains.
 */
export function AudioWaveformOverlay({
  thumbnail,
  id,
  resolve,
  className = "inset-x-0 top-0 aspect-4/3 px-2 py-[18%]",
}: {
  thumbnail: string | null;
  id: string;
  resolve: () => WaveTarget | undefined | Promise<WaveTarget | undefined>;
  /** Position, size and padding above the preview; the default fits the 4:3 tile. */
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useSeen(box, !thumbnail);
  const peaks = usePeaks(thumbnail ? undefined : id, resolve, seen);
  if (thumbnail) return null;
  return (
    <div
      ref={box}
      data-slot="audio-waveform"
      className={cn("pointer-events-none absolute", className, peaks && "bg-secondary")}
    >
      {peaks && <WaveformCanvas peaks={peaks} className="size-full" />}
    </div>
  );
}
