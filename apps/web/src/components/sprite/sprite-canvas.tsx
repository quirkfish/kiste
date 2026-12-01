// Flipbook building blocks shared by the player (viewer) and tiles: the canvas that draws a frame, the clock that
// advances the frame, and the shared clock of "Play all".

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
 * The clock of "Play all": the time (`performance.now()`) at which all tiles started together at frame 0; `null` while
 * the toggle is off. A context rather than a prop, so that `memo` cards do not all re-render when only the toggle changes.
 */
const PlayAll = createContext<number | null>(null);
export const PlayAllProvider = PlayAll.Provider;
export const usePlayAll = () => use(PlayAll);

/**
 * The frame of a clock that started at frame 0 at `epoch` (`clockFrame`); without `epoch` it stays at 0. It ticks in
 * steps of `1000 / fps` ms but computes the frame from the time: tiles with the same `epoch` stay in sync even if a
 * timer fires late.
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

/** Is `ref` currently in the visible area? Without IntersectionObserver (jsdom) it counts as visible. */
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

/** Size of a cell in image pixels: if the division is not exact, a cell is at most one pixel smaller. */
const cellSize = (sheet: ResolvedSpriteSheet, width: number, height: number) => ({
  width: Math.ceil(width / sheet.columns),
  height: Math.ceil(height / sheet.rows),
});

/**
 * One frame of the sprite sheet at `src`, pixel-exact: the canvas has the size of one cell in image pixels, is drawn
 * without smoothing and scaled up via CSS (`image-rendering: pixelated`), undistorted in the cell's aspect ratio and
 * fitted into the frame (`className`, default: the parent's whole area). For that the frame is a size container: the
 * canvas is as wide as the frame, but at most as wide as its height allows at this aspect ratio
 * (`min(100cqw, r · 100cqh)`). The image loads once as a hidden `<img>`; each frame is just another crop of it, not a
 * new load. `data-frame` gives the frame (from 0), `data-loaded` is set once the image is there.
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
  /** Name for screen readers; without it the canvas is decorative (`aria-hidden`). */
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
    // Same-sized area for all frames.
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
