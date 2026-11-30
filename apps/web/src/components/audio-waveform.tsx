import { type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  cachedPeaks,
  drawWaveform,
  loadPeaks,
  type Peaks,
  WAVEFORM_MAX_BYTES,
} from "@/lib/waveform";

/** Die Datei, deren Wellenform gezeigt wird: Cache-Schlüssel (`sha256`, sonst die Adresse), Adresse und Größe. */
export type WaveTarget = { key: string; url: string; size: number };

/** Eine Datei der Version als `WaveTarget`; ohne `sha256` (Gast-Quelle) ist die Adresse der Schlüssel. */
export function waveTarget(file: { sha256?: string; size: number }, url: string): WaveTarget {
  return { key: file.sha256 ?? url, url, size: file.size };
}

/** Wird `ref` sichtbar (IntersectionObserver)? Einmal sichtbar, bleibt es `true`. Ohne Observer gilt es als sichtbar. */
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
 * Die Peaks der Datei, sobald `active` gilt: `resolve` liefert die Datei (oder holt sie erst, z. B. die Version einer
 * Bibliotheks-Karte); `id` bestimmt, wann neu zu laden ist. Dateien über `WAVEFORM_MAX_BYTES` und Fehler ergeben keine
 * Peaks. Beim Entfernen bricht das Laden ab.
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
    // Ohne Web Audio (alte Browser, jsdom) gibt es keine Wellenform; dann wird auch nichts geholt.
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
 * Wie weit `player` ist (0 … 1). Während der Wiedergabe jedes Bild (flüssig), bei `prefers-reduced-motion` nur mit
 * `timeupdate` (einige Male je Sekunde).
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

/** Ändert sich bei jedem Wechsel des Themes (Klasse `dark` am Dokument): Dann zeichnet das Canvas neu. */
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
 * Die gezeichnete Wellenform (rein dekorativ, `aria-hidden`; bedient wird über Knopf bzw. Player). Farben aus dem Theme:
 * gedämpfter Text, das Gespielte (`progress`, 0 … 1) im Signal; auf der Bühne beides weiß (`--wave`, `--wave-played`).
 * Zeichnet neu, wenn sich Größe, Theme oder Fortschritt ändern.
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
  // biome-ignore lint/correctness/useExhaustiveDependencies: Theme und Größe ändern die Farben bzw. Pixel des Canvas, ohne im Effekt vorzukommen
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const style = getComputedStyle(element);
    // Auf der Bühne setzt sie `--wave` und `--wave-played` (weiß, ADR 0029); in der Hülle gelten Text und Signal.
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
 * Wellenform einer Audio-Kachel (Kontaktabzug, Bibliotheks-Karte) über dem Thumbnail und unter dem Abspielknopf. Das
 * Elternelement ist positioniert; Klicks gehen durch auf die Kachel. Hat die Version ein Thumbnail (`thumb-256`, z. B. ein
 * Spektrogramm vom Agenten), zeigt die Kachel das und hier ist nichts. Die Datei lädt erst, wenn die Kachel ins Bild kommt;
 * bis dahin und ohne Wellenform (zu groß, Fehler) bleibt das Thumbnail mit dem Symbol des Typs.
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
  /** Lage, Größe und Innenabstand über der Vorschau; der Standard passt auf die 4:3-Kachel. */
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
