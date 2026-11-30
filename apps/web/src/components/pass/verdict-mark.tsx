import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Die Striche (Mockup, Richtung D) in einem Feld von 200 × 120; sie werden auf die Größe der Bühne gestreckt. Der Ring
 * endet oben ein Stück hinter seinem Anfang, wie ein Stift, der übers Ziel läuft: Ein Ende knapp neben dem Anfang ließ
 * gestreckt und vom Filter verschoben eine Lücke.
 */
const PATHS = {
  ring: ["M100 10C46 6 8 34 12 62c4 34 52 52 98 48 50-4 84-28 78-62C184 22 152 6 84 13"],
  cross: ["M20 14 184 106", "M184 16 18 104"],
};

/**
 * Streckt einen Pfad aus `PATHS` auf `width` × `height` px. Alle Befehle dort (M, C, c und die folgenden Paare) bestehen
 * aus Zahlenpaaren x, y; jede erste Zahl eines Paars wird mit `width / 200`, jede zweite mit `height / 120` multipliziert.
 * So bleibt der Strich gleich dick (statt `preserveAspectRatio="none"` mit `vector-effect`, wobei Chrome die Strichlänge
 * aus `pathLength` falsch anwendet und die Linie in Stücke zerfällt).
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
 * Wo in `host` die Bühne steht (die Fläche des Viewers ohne seine Werkzeugleiste, beim Ton die Wellenform), in px relativ
 * zu `host`, damit das Zeichen auf dem Inhalt liegt und nicht auf den Werkzeugen. Gemessen, solange `active`: bei jeder
 * Größenänderung und wenn der Viewer seinen Inhalt tauscht (er lädt nach). Ohne Bühne `host` selbst.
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
 * Das Fettstift-Zeichen eines Urteils auf dem Inhalt (ADR 0029, Abschnitt 5): „Passt“ ein gelber Ring (`stage-favorite`),
 * „Keiner passt“ ein rotes Kreuz (`stage-mark-none`). Mit `draw` wird es gezogen (0,4 s, Klassen in `index.css`), sonst
 * steht es fertig da. Die leichte Unruhe der Linie macht ein SVG-Filter (`feTurbulence` verschiebt den Strich); seine ID
 * ist je Zeichen eigen (`useId`), denn ein zweites kann gleichzeitig stehen. Das Feld misst sich selbst
 * (`ResizeObserver`), die Pfade stehen in Pixeln. Kein `style`-Attribut (ADR 0007): Farbe, Strich und Filter sind
 * Attribute und Klassen. Für Screenreader ausgeblendet, das Urteil steht als Text daneben.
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
