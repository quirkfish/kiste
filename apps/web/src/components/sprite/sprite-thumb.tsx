import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { PauseIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import {
  SpriteCanvas,
  useClockFrame,
  useInView,
  usePlayAll,
} from "@/components/sprite/sprite-canvas";
import { Button } from "@/components/ui/button";
import { prefersReducedMotion, type ResolvedSpriteSheet } from "@/lib/sprite-sheet";

/**
 * Woraus die Kachel animiert: `thumb-1024` (gleichmäßig verkleinert, das Raster bleibt), sonst das Original, sonst das
 * Listen-Thumbnail. Erst wenn die Kachel spielt, fragt sie die Renditions ab; das Bild lädt einmal für alle Frames.
 */
function useSheetSource(
  active: boolean,
  assetId: string,
  number: number,
  mainPath: string | undefined,
  fallbackSha256: string | null,
): string | undefined {
  const renditions = useQuery({ ...renditionsQuery(assetId, number), enabled: active });
  if (!active || renditions.isPending) return undefined;
  const thumb = renditions.data?.items.find((item) => item.kind === "thumb-1024");
  if (thumb) return blobUrl(thumb.sha256);
  if (mainPath) return fileUrl(assetId, number, mainPath);
  return fallbackSha256 ? blobUrl(fallbackSha256) : undefined;
}

/**
 * Animation eines Sprite-Sheets über dem Thumbnail einer Kachel (Kontaktabzug, Bibliothek): Sie spielt, solange der
 * Zeiger über der Kachel (dem umgebenden `<li>`) liegt, der Fokus in ihr steht oder sie die hervorgehobene ist
 * (`current`), und mit „Alle abspielen“ (`PlayAllProvider`) im gemeinsamen Takt aller Kacheln. Bei
 * `prefers-reduced-motion` nur mit „Alle abspielen“, dem ausdrücklichen Klick. Kacheln außerhalb des Bildes ruhen. Sie
 * liegt über der Vorschau (`aspect-4/3` oben in der Kachel) und lässt Klicks durch.
 */
export function SpriteThumb({
  sheet,
  assetId,
  number,
  mainPath,
  fallbackSha256,
  current = false,
}: {
  sheet: ResolvedSpriteSheet;
  assetId: string;
  number: number;
  mainPath?: string;
  fallbackSha256: string | null;
  current?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    const item = box.current?.closest("li");
    if (!item) return;
    const listeners: [string, () => void][] = [
      ["pointerenter", () => setHover(true)],
      ["pointerleave", () => setHover(false)],
      ["focusin", () => setFocus(true)],
      ["focusout", () => setFocus(item.contains(document.activeElement))],
    ];
    for (const [type, listener] of listeners) item.addEventListener(type, listener);
    return () => {
      for (const [type, listener] of listeners) item.removeEventListener(type, listener);
    };
  }, []);
  const playAll = usePlayAll();
  const own = !prefersReducedMotion() && (hover || focus || current);
  const [ownEpoch, setOwnEpoch] = useState<number | null>(null);
  useEffect(() => setOwnEpoch(own ? performance.now() : null), [own]);
  const inView = useInView(box);
  const epoch = inView ? (playAll ?? ownEpoch) : null;
  const active = epoch !== null;
  const src = useSheetSource(active, assetId, number, mainPath, fallbackSha256);
  const frame = useClockFrame(sheet.fps, sheet.frames, epoch);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!active) setLoaded(false);
  }, [active]);

  return (
    <div
      ref={box}
      data-slot="sprite-thumb"
      data-playing={active || undefined}
      className={cn(
        "pointer-events-none absolute inset-x-0 top-0 grid aspect-4/3 place-items-center overflow-hidden",
        active && loaded && "bg-muted",
      )}
    >
      {active && src && (
        <SpriteCanvas
          src={src}
          sheet={sheet}
          frame={frame}
          className="size-full object-contain"
          onLoadChange={(state) => setLoaded(state === "loaded")}
        />
      )}
    </div>
  );
}

/**
 * Schalter „Alle abspielen“: startet alle sichtbaren Sprite-Kacheln gemeinsam bei Frame 0 (`epoch`) und hält sie wieder
 * an. Er ist der ausdrückliche Klick, der auch bei `prefers-reduced-motion` abspielt.
 */
export function PlayAllToggle({
  epoch,
  onChange,
}: {
  epoch: number | null;
  onChange: (epoch: number | null) => void;
}) {
  const { t } = useTranslation();
  const on = epoch !== null;
  return (
    <Button
      type="button"
      variant={on ? "default" : "outline"}
      size="sm"
      aria-pressed={on}
      onClick={() => onChange(on ? null : performance.now())}
      className="max-lg:min-h-11"
    >
      {on ? <PauseIcon /> : <PlayIcon />}
      {t("sprite.playAll")}
    </Button>
  );
}
