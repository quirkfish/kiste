import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The strokes (mockup, direction D) in a 200 × 120 box; they are stretched to the stage's size. The ring ends at the
 * top a little past its start, like a pen overshooting: an end just short of the start left a gap once stretched and
 * displaced by the filter.
 */
const PATHS = {
  ring: ["M100 10C46 6 8 34 12 62c4 34 52 52 98 48 50-4 84-28 78-62C184 22 152 6 84 13"],
  cross: ["M20 14 184 106", "M184 16 18 104"],
};

/**
 * Stretches a path from `PATHS` to `width` × `height` px. All commands there (M, C, c and the following pairs) consist
 * of x, y number pairs; the first number of each pair is multiplied by `width / 200`, the second by `height / 120`. That
 * keeps the stroke width constant (instead of `preserveAspectRatio="none"` with `vector-effect`, where Chrome applies the
 * stroke length from `pathLength` wrongly and the line falls apart).
 */
export function stretchPath(d: string, width: number, height: number) {
  let i = 0;
  return d.replace(/-?\d+(\.\d+)?/g, (n) => {
    const factor = i++ % 2 === 0 ? width / 200 : height / 120;
    return String(Math.round(Number(n) * factor * 10) / 10);
  });
}

export type StageBox = { top: number; left: number; width: number; height: number };

/**
 * Where the stage is inside `host` (the viewer's area without its toolbar, the waveform for audio), in px relative to
 * `host`, so the mark sits on the content and not on the tools. Measured while `active`: on every resize and when the
 * viewer swaps its content (it loads lazily). Without a stage, `host` itself.
 */
export function useStageBox(host: RefObject<HTMLElement | null>, active: boolean) {
  const [box, setBox] = useState<StageBox>();
  useLayoutEffect(() => {
    const element = host.current;
    if (!active || !element) return;
    const measure = () => {
      const outer = element.getBoundingClientRect();
      const stage = element.querySelector("[data-slot=stage], [data-slot=pass-wave]");
      const inner = stage?.getBoundingClientRect() ?? outer;
      const next = {
        top: inner.top - outer.top,
        left: inner.left - outer.left,
        width: inner.width,
        height: inner.height,
      };
      setBox((now) =>
        now && (Object.keys(next) as (keyof StageBox)[]).every((k) => now[k] === next[k])
          ? now
          : next,
      );
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const stage = element.querySelector("[data-slot=stage], [data-slot=pass-wave]");
    if (stage) resize.observe(stage);
    const mutation = new MutationObserver(measure);
    mutation.observe(element, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [host, active]);
  return box;
}

/**
 * A verdict's marker stroke on the content (ADR 0029, section 5): "Fits" a yellow ring (`stage-favorite`), "None fit" a
 * red cross (`stage-mark-none`). With `draw` it is drawn (0.4 s, classes in `index.css`), otherwise it appears complete.
 * The line's slight wobble comes from an SVG filter (`feTurbulence` displaces the stroke); its ID is unique per mark
 * (`useId`), since a second one can be shown at the same time. The box measures itself (`ResizeObserver`), the paths
 * are in pixels. No `style` attribute (ADR 0007): colour, stroke and filter are attributes and classes. Hidden from
 * screen readers; the verdict is next to it as text.
 */
export function VerdictMark({
  kind,
  draw = false,
  className,
}: {
  kind: "ring" | "cross";
  draw?: boolean;
  className?: string;
}) {
  const filter = `verdict-rough-${useId().replace(/[^\w-]/g, "")}`;
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setSize((now) => (now?.width === width && now.height === height ? now : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const ready = size !== undefined && size.width > 0 && size.height > 0;
  return (
    <svg
      ref={ref}
      aria-hidden
      data-slot="verdict-mark"
      data-kind={kind}
      data-draw={draw ? "" : undefined}
      viewBox={ready ? `0 0 ${size.width} ${size.height}` : undefined}
      className={cn(
        "verdict-mark absolute top-[7%] left-[5%] h-[86%] w-[90%] overflow-visible",
        kind === "ring" ? "text-stage-favorite" : "text-stage-mark-none",
        className,
      )}
    >
      <filter
        id={filter}
        x="-5%"
        y="-5%"
        width="110%"
        height="110%"
        colorInterpolationFilters="sRGB"
      >
        <feTurbulence type="fractalNoise" baseFrequency="0.012" numOctaves={2} seed={3} />
        <feDisplacementMap in="SourceGraphic" scale={7} />
      </filter>
      {ready && (
        <g
          filter={`url(#${filter})`}
          fill="none"
          stroke="currentColor"
          strokeWidth={6}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {PATHS[kind].map((d) => (
            <path key={d} d={stretchPath(d, size.width, size.height)} pathLength={1} />
          ))}
        </g>
      )}
    </svg>
  );
}
