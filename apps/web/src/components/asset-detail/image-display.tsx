import {
  ContrastIcon,
  CrosshairIcon,
  GhostIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  ScalingIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ImageLayer,
  type ImageLayerState,
  type ImageSource,
  useImageLayer,
} from "@/components/asset-detail/image-layer";
import { PinLayer, PinStatus, usePointTool } from "@/components/asset-detail/image-pins";
import { useImageGestures } from "@/components/asset-detail/use-image-gestures";
import { useImageView } from "@/components/asset-detail/use-image-view";
import { STAGE_HUG, STAGE_SIZE, ToolButton } from "@/components/asset-detail/viewer-ui";
import type { PinsApi } from "@/components/pins/pins-provider";
import { useShortcuts } from "@/components/shortcuts";
import { Stage } from "@/components/ui/stage";
import { type Rect, splitClips, visibleRect } from "@/lib/compare-slider";
import { commonSize, isActualSize, MAX_SCALE, ZOOM_STEP } from "@/lib/image-view";
import { cn } from "@/lib/utils";

/** Edge length of a checkerboard square in screen pixels, independent of zoom. */
const CHECKER = 8;

export type ImageDisplayProps = ImageSource & {
  /**
   * Second image over the first (version comparison): it is visible right of the divider `split`, the first to the
   * left. Both images get the same display size and share zoom and position.
   */
  overlay?: ImageSource;
  /**
   * Position of the divider as a fraction of the visible image area (0 to 1, see `visibleRect`); only with `overlay`.
   * So it stays on the image even when the image is narrower than the frame.
   */
  split?: number;
  /**
   * Controls inside the frame, e.g. the divider; they lie above the images. As a function they receive the visible
   * image area in frame pixels (`undefined` while frame or image size are unknown).
   */
  children?: ReactNode | ((visible: Rect | undefined) => ReactNode);
  /**
   * The page's anchored comments (F-53): their markers lie over the image, and a pin can be placed. Without them (or
   * with `overlay`, the comparison) the image is just an image.
   */
  pins?: PinsApi | null;
};

/** The message (load error) and the hint (loading) for an image, as text keys; `undefined` when there is nothing to say. */
function noteKeys(layer: ImageLayerState) {
  return {
    message:
      layer.full === "failed"
        ? layer.preview === "loaded"
          ? "viewer.image.fullFailed"
          : "viewer.image.failed"
        : undefined,
    status:
      layer.full === "loading"
        ? layer.preview === "loaded"
          ? "viewer.image.loadingFull"
          : "common.loading"
        : undefined,
  } as const;
}

/**
 * Image with zoom, panning, transparency checkerboard and display of size and zoom level. It knows only URLs and
 * dimensions, not the asset; the version comparison puts a second image on top with `overlay`. Restart with `key` for
 * a new `src`. Images are always an `<img>`, never a document (N-4).
 */
export function ImageDisplay({
  overlay,
  split = 0.5,
  children,
  pins,
  ...source
}: ImageDisplayProps) {
  const { t, i18n } = useTranslation();
  // On the dark stage the checkerboard is dark (ADR 0029); the light one is one click away.
  const [dark, setDark] = useState(true);
  const [showGhosts, setShowGhosts] = useState(true);
  const base = useImageLayer(source);
  const top = useImageLayer(overlay);

  // With two images, the area both fit into applies; each keeps its aspect ratio on it.
  const size = overlay ? commonSize(base.size, top.size) : base.size;
  // Vector images fill the frame when fitted; with two images only if both are vector images.
  const image = size && { ...size, vector: !!source.vector && (!overlay || !!overlay.vector) };
  const imageView = useImageView(image);
  // On phones (below `lg`) the stage takes the image's shape: a 4:3 image does not sit between empty bands in a stage
  // almost twice as tall, it fills it.
  const hug = image !== undefined;
  // Pins exist only on a single image, not in a comparison of two.
  const pinned = overlay ? undefined : (pins ?? undefined);
  const pointTool = usePointTool(imageView, image, pinned);
  // Whoever may comment may place pins (`canPlace`); every role sees markers and ghost pins.
  const placeable = !!pinned?.canPlace;
  // The stage handles `P` itself (the page's shortcuts are disabled on it); the help still lists it.
  useShortcuts(
    placeable ? [{ key: "p", description: "viewer.image.pins.shortcut", stage: true }] : [],
  );
  const gestures = useImageGestures(imageView, pinned && pointTool.tool);
  const { view, frame, isFit, canPan } = imageView;
  const scale = view?.scale ?? 1;
  const placement = view && image ? { canvas: image, view } : undefined;
  const visible = view && image && frame ? visibleRect(view, image, frame) : undefined;
  const clips = splitClips(split, visible, frame?.width);
  const position = view && `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px)`;

  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  // With two images each message says which one it means.
  const notes = (overlay ? [source, overlay] : [source]).flatMap((one, index) => {
    const keys = noteKeys(index === 0 ? base : top);
    const say = (key: string) =>
      overlay ? t("viewer.image.named", { name: one.alt, text: t(key) }) : t(key);
    return [
      keys.message && { src: one.src, role: "alert" as const, text: say(keys.message) },
      keys.status && { src: one.src, role: "status" as const, text: say(keys.status) },
    ].filter((note) => !!note);
  });

  return (
    <section
      aria-label={t(overlay ? "viewer.image.compareLabel" : "viewer.image.label")}
      className="grid gap-2"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm empty:hidden">
        <div className="flex items-center gap-1">
          <ToolButton
            label={t("viewer.image.zoomOut")}
            hint="-"
            atLimit={isFit}
            onClick={() => imageView.zoomBy(1 / ZOOM_STEP)}
          >
            <MinusIcon />
          </ToolButton>
          <span className="min-w-12 text-center tabular-nums">{percent.format(scale)}</span>
          <ToolButton
            label={t("viewer.image.zoomIn")}
            hint="+"
            atLimit={scale >= MAX_SCALE}
            onClick={() => imageView.zoomBy(ZOOM_STEP)}
          >
            <PlusIcon />
          </ToolButton>
          <ToolButton
            label={t("viewer.image.fit")}
            hint="0"
            pressed={isFit}
            onClick={imageView.fit}
          >
            <MaximizeIcon />
          </ToolButton>
          <ToolButton
            label={t("viewer.image.actual")}
            hint="1"
            pressed={isActualSize(scale)}
            // A fitted vector image is already larger than 1:1, and zooming below fit is not possible.
            atLimit={isFit && scale > 1}
            onClick={imageView.actual}
          >
            <ScalingIcon />
          </ToolButton>
        </div>
        <ToolButton
          label={t("viewer.image.darkChecker")}
          pressed={dark}
          onClick={() => setDark((on) => !on)}
        >
          <ContrastIcon />
        </ToolButton>
        {pinned && (
          <>
            {placeable && (
              <ToolButton
                label={t("viewer.image.pins.place")}
                hint="P"
                pressed={pointTool.active}
                atLimit={!pointTool.ready}
                // `detail` is 0 when the keyboard triggered the button: then the crosshair shows too.
                onClick={(event) => pointTool.toggle(event.detail === 0)}
              >
                <CrosshairIcon />
              </ToolButton>
            )}
            {pinned.ghosts.length > 0 && (
              <ToolButton
                label={t("viewer.image.pins.ghosts")}
                pressed={showGhosts}
                onClick={() => setShowGhosts((on) => !on)}
              >
                <GhostIcon />
              </ToolButton>
            )}
          </>
        )}
        {/* With two images there is no single size; the differences are in the metadata table. */}
        {image && !overlay && !base.sizeGuessed && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {number.format(Math.round(image.width))} × {number.format(Math.round(image.height))} px
          </span>
        )}
      </div>

      {/* The tool hint sits above the image: below a tall stage it would be off screen. */}
      {pinned && (
        <PinStatus tool={pointTool} view={view} canvas={image} locale={i18n.resolvedLanguage} />
      )}

      {/* The frame takes keys, wheel and dragging. If the image fits, vertical swipes on phones keep scrolling the page. */}
      <Stage
        ref={imageView.stage}
        role="application"
        tabIndex={0}
        aria-label={
          overlay
            ? t("viewer.image.compareStage", { a: source.alt, b: overlay.alt })
            : t("viewer.image.stage", { name: source.alt })
        }
        aria-keyshortcuts={`+ - 0 1 ${placeable ? "P " : ""}ArrowLeft ArrowRight ArrowUp ArrowDown`}
        data-checker={dark ? "dark" : "light"}
        className={cn(
          STAGE_SIZE,
          hug && STAGE_HUG,
          // `Stage` clips with `clip` instead of `hidden`: then the frame is not a scroll container that a focused
          // marker at the edge could shift.
          "select-none",
          pointTool.active
            ? "cursor-crosshair"
            : canPan && (gestures.dragging ? "cursor-grabbing" : "cursor-grab"),
        )}
        style={{
          // When fitted, vertical swipes stay with the page.
          touchAction: canPan ? "none" : "pan-y",
          ["--stage-ratio" as string]: hug ? `${image.width} / ${image.height}` : undefined,
        }}
        {...gestures.props}
      >
        {/* The checkerboard lies only under the image, at screen size (not scaled). */}
        {view && image && (base.visible || top.visible) && (
          <div
            data-slot="checkerboard"
            aria-hidden
            className="checkerboard absolute top-0 left-0"
            style={{
              width: image.width * view.scale,
              height: image.height * view.scale,
              transform: position,
              ["--checker" as string]: `${CHECKER}px`,
            }}
          />
        )}
        {/* With two images each shows only its side of the divider: transparency in the top one does not let the bottom one show through. */}
        <ImageLayer
          source={source}
          layer={base}
          placement={placement}
          contain={!!overlay}
          clip={overlay && clips.before}
        />
        {overlay && (
          <ImageLayer
            source={overlay}
            layer={top}
            placement={placement}
            contain
            clip={clips.after}
          />
        )}
        {pinned && view && image && frame && (
          <PinLayer
            pins={pinned}
            view={view}
            canvas={image}
            frame={frame}
            tool={pointTool}
            showGhosts={showGhosts}
          />
        )}
        {typeof children === "function" ? children(visible) : children}
      </Stage>
      {notes.map((note) => (
        <p
          key={`${note.role}-${note.src}`}
          role={note.role}
          className={
            note.role === "alert" ? "text-destructive text-sm" : "text-muted-foreground text-sm"
          }
        >
          {note.text}
        </p>
      ))}
    </section>
  );
}
