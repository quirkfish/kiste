import { useQuery } from "@tanstack/react-query";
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
import { cn } from "@/lib/utils";

/**
 * What the tile animates from: `thumb-1024` (scaled down evenly, the grid is preserved), otherwise the original,
 * otherwise the list thumbnail. The tile queries the renditions only once it plays; the image loads once for all frames.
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
 * Animation of a sprite sheet over a tile's thumbnail (contact sheet, library): it plays while the pointer is over the
 * tile (the surrounding `<li>`), focus is inside it or it is the highlighted one (`current`), and with "Play all"
 * (`PlayAllProvider`) in the shared clock of all tiles. With `prefers-reduced-motion` only via "Play all", the explicit
 * click. Tiles outside the viewport rest. It lies over the preview (`aspect-4/3` at the top of the tile) and lets clicks
 * through.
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
        active && loaded && "bg-secondary",
      )}
    >
      {active && src && (
        <SpriteCanvas
          src={src}
          sheet={sheet}
          frame={frame}
          onLoadChange={(state) => setLoaded(state === "loaded")}
        />
      )}
    </div>
  );
}

/**
 * The "Play all" toggle: starts all visible sprite tiles together at frame 0 (`epoch`) and stops them again. It is the
 * explicit click that plays even with `prefers-reduced-motion`.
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
