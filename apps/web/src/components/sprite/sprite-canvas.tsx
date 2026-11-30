// Bausteine des Flipbooks, die Player (Viewer) und Kacheln teilen: das Canvas, das einen Frame zeichnet, die Uhr, die den
// Frame weiterzählt, und der gemeinsame Takt von „Alle abspielen“.

import {
  createContext,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { clockFrame, frameRect, type ResolvedSpriteSheet } from "@/lib/sprite-sheet";
import { cn } from "@/lib/utils";

/**
 * Der Takt von „Alle abspielen“: der Zeitpunkt (`performance.now()`), zu dem alle Kacheln gemeinsam mit Frame 0
 * begannen; `null`, solange der Schalter aus ist. Ein Kontext statt einer Eigenschaft, damit Karten mit `memo` nicht
 * alle neu rendern, wenn nur der Schalter wechselt.
 */
const PlayAll = createContext<number | null>(null);
export const PlayAllProvider = PlayAll.Provider;
export const usePlayAll = () => use(PlayAll);

/**
 * Der Frame einer Uhr, die bei `epoch` mit Frame 0 begann (`clockFrame`); ohne `epoch` steht sie auf 0. Sie zählt in
 * Schritten von `1000 / fps` ms, rechnet den Frame aber aus der Zeit: Kacheln mit derselben `epoch` zeigen denselben Takt,
 * auch wenn ein Zeitgeber später feuert.
 */
export function useClockFrame(fps: number, frames: number, epoch: number | null): number {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (epoch === null) {
      setFrame(0);
      return;
    }
    const tick = () => setFrame(clockFrame(epoch, performance.now(), fps, frames));
    tick();
    const id = setInterval(tick, 1000 / fps);
    return () => clearInterval(id);
  }, [epoch, fps, frames]);
  return frame;
}

/** Liegt `ref` gerade im sichtbaren Bereich? Ohne IntersectionObserver (jsdom) gilt es als sichtbar. */
export function useInView(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (entry) setInView(entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return inView;
}

/** Größe einer Zelle in Pixeln des Bildes: Geht die Teilung nicht auf, ist eine Zelle höchstens ein Pixel kleiner. */
const cellSize = (sheet: ResolvedSpriteSheet, width: number, height: number) => ({
  width: Math.ceil(width / sheet.columns),
  height: Math.ceil(height / sheet.rows),
});

/**
 * Ein Frame des Sprite-Sheets unter `src`, pixelgenau: Das Canvas hat die Größe einer Zelle in Pixeln des Bildes, wird
 * ohne Glätten gezeichnet und per CSS (`image-rendering: pixelated`) vergrößert – unverzerrt im Seitenverhältnis der
 * Zelle und eingepasst in den Rahmen (`className`, Standard: die ganze Fläche des Elternelements). Dafür ist der Rahmen
 * ein Size-Container: Das Canvas ist so breit wie der Rahmen, höchstens aber so breit, wie es seine Höhe bei diesem
 * Seitenverhältnis erlaubt (`min(100cqw, r · 100cqh)`). Das Bild lädt einmal als verstecktes `<img>`; jeder Frame ist nur
 * ein anderer Ausschnitt davon, kein neues Laden. `data-frame` nennt den Frame (ab 0), `data-loaded` steht, sobald das
 * Bild da ist.
 */
export function SpriteCanvas({
  src,
  sheet,
  frame,
  className,
  label,
  onLoadChange,
}: {
  src: string;
  sheet: ResolvedSpriteSheet;
  frame: number;
  className?: string;
  /** Name für Screenreader; ohne ist das Canvas Dekoration (`aria-hidden`). */
  label?: string;
  onLoadChange?: (state: "loaded" | "failed") => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<{ src: string; width: number; height: number } | null>(null);
  const ready = loaded?.src === src;
  const cell = ready ? cellSize(sheet, loaded.width, loaded.height) : null;

  useLayoutEffect(() => {
    const img = image.current;
    const element = canvas.current;
    if (!ready || !img || !element || img.naturalWidth === 0) return;
    const { naturalWidth: width, naturalHeight: height } = img;
    // Gleich große Fläche für alle Frames.
    const { width: w, height: h } = cellSize(sheet, width, height);
    if (element.width !== w) element.width = w;
    if (element.height !== h) element.height = h;
    const context = element.getContext("2d");
    if (!context) return;
    const rect = frameRect(sheet, width, height, frame);
    context.imageSmoothingEnabled = false;
    context.clearRect(0, 0, w, h);
    context.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  }, [ready, sheet, frame]);

  return (
    <div
      data-slot="sprite-frame"
      style={{ containerType: "size" }}
      className={cn("grid size-full place-items-center overflow-hidden", className)}
    >
      <img
        ref={image}
        src={src}
        alt=""
        hidden
        decoding="async"
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
          setLoaded({ src, width, height });
          onLoadChange?.("loaded");
        }}
        onError={() => onLoadChange?.("failed")}
      />
      <canvas
        ref={canvas}
        data-slot="sprite-canvas"
        data-frame={frame}
        data-loaded={ready || undefined}
        role={label ? "img" : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        style={
          cell
            ? {
                aspectRatio: `${cell.width} / ${cell.height}`,
                width: `min(100cqw, ${cell.width / cell.height} * 100cqh)`,
              }
            : { width: 0, height: 0 }
        }
        className="[image-rendering:pixelated]"
      />
    </div>
  );
}
