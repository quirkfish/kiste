// Bausteine des Flipbooks, die Player (Viewer) und Kacheln teilen: das Canvas, das einen Frame zeichnet, die Uhr, die den
// Frame weiterzählt, und der gemeinsame Takt von „Alle abspielen“.
import { cn } from "cn";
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

/**
 * Ein Frame des Sprite-Sheets unter `src`, pixelgenau: Das Canvas hat die Größe einer Zelle in Pixeln des Bildes, wird
 * ohne Glätten gezeichnet und per CSS (`image-rendering: pixelated`) vergrößert. Das Bild lädt einmal als verstecktes
 * `<img>`; jeder Frame ist nur ein anderer Ausschnitt davon, kein neues Laden. `data-frame` nennt den Frame (ab 0),
 * `data-loaded` steht, sobald das Bild da ist.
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
  const [loaded, setLoaded] = useState<string | null>(null);
  const ready = loaded === src;

  useLayoutEffect(() => {
    const img = image.current;
    const element = canvas.current;
    if (!ready || !img || !element || img.naturalWidth === 0) return;
    const { naturalWidth: width, naturalHeight: height } = img;
    // Gleich große Fläche für alle Frames: Geht die Teilung nicht auf, ist eine Zelle höchstens ein Pixel kleiner.
    const w = Math.ceil(width / sheet.columns);
    const h = Math.ceil(height / sheet.rows);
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
    <>
      <img
        ref={image}
        src={src}
        alt=""
        hidden
        decoding="async"
        onLoad={() => {
          setLoaded(src);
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
        className={cn("[image-rendering:pixelated]", className)}
      />
    </>
  );
}
