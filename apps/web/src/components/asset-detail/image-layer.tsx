import { useState } from "react";
import { isPixelated, previewSize, type Size, type View } from "@/lib/image-view";
import { cn } from "@/lib/utils";

/** Load state of an `<img>`. */
type Load = "loading" | "loaded" | "failed";

/** An image whose dimensions stay unknown (e.g. SVG without a size) gets this area; it is never displayed. */
const FALLBACK_SIZE: Size = { width: 512, height: 512 };

const naturalSize = (img: HTMLImageElement): Size | undefined =>
  img.naturalWidth > 0 && img.naturalHeight > 0
    ? { width: img.naturalWidth, height: img.naturalHeight }
    : undefined;

/** An image for `ImageDisplay`: the URLs, the dimensions from the metadata and the alt text. */
export type ImageSource = {
  /** The image at full resolution. */
  src: string;
  /** Smaller version: loaded and shown first, the original only afterwards (large PNGs). */
  previewSrc?: string;
  /** Dimensions of the original if known (e.g. from the metadata); otherwise those of the loaded image. */
  width?: number;
  height?: number;
  alt: string;
  /** Vector image (SVG): stays smooth even when magnified a lot. */
  vector?: boolean;
};

/**
 * Load state and dimensions of an image (preview first, then the original). Without `source` the hook idles, so a
 * component can call it for an image that exists only sometimes. Restarts for a new `src` when the component is
 * remounted with `key`.
 */
export function useImageLayer(source: ImageSource | undefined) {
  const [preview, setPreview] = useState<Load>("loading");
  const [full, setFull] = useState<Load>("loading");
  const [previewNatural, setPreviewNatural] = useState<Size>();
  const [fullNatural, setFullNatural] = useState<Size>();
  const [sizeGuessed, setSizeGuessed] = useState(false);

  // What the browser renders counts (with EXIF rotation); before that the preview on the original's area.
  const declared =
    source?.width && source.height ? { width: source.width, height: source.height } : undefined;
  return {
    preview,
    full,
    size: fullNatural ?? (previewNatural ? previewSize(previewNatural, declared) : declared),
    /** The dimensions are only an assumption for the area (SVG without a size): they do not belong in the display. */
    sizeGuessed,
    /** Is anything visible yet (preview or original)? */
    visible: preview === "loaded" || full === "loaded",
    onPreviewLoad(img: HTMLImageElement) {
      setPreviewNatural(naturalSize(img));
      setPreview("loaded");
    },
    onPreviewError: () => setPreview("failed"),
    onFullLoad(img: HTMLImageElement) {
      const known = naturalSize(img) ?? declared;
      setFullNatural(known ?? FALLBACK_SIZE);
      setSizeGuessed(!known);
      setFull("loaded");
    },
    onFullError: () => setFull("failed"),
  };
}
export type ImageLayerState = ReturnType<typeof useImageLayer>;

/**
 * The image on the area `canvas`, at position `view` in the frame. With `contain` it keeps its aspect ratio and is
 * centred on the area (two images of different shape share one); `clip` crops it (CSS `clip-path` in frame
 * coordinates). Without `placement` it is invisible but already loading.
 */
export function ImageLayer({
  source,
  layer,
  placement,
  contain,
  clip,
}: {
  source: ImageSource;
  layer: ImageLayerState;
  placement?: { canvas: Size; view: View };
  contain?: boolean;
  clip?: string;
}) {
  const { preview, full } = layer;
  const { canvas, view } = placement ?? {};
  // Screen pixels per image pixel: a smaller image on a larger area is magnified more.
  const ratio =
    canvas && layer.size
      ? Math.min(canvas.width / layer.size.width, canvas.height / layer.size.height)
      : 1;
  const pixelated = isPixelated((view?.scale ?? 1) * ratio) && !source.vector;
  const fit = cn("absolute inset-0 size-full max-w-none", contain && "object-contain");

  const content = (
    <div
      className={cn("absolute top-0 left-0 origin-top-left", !placement && "invisible")}
      style={
        canvas && view
          ? {
              width: canvas.width,
              height: canvas.height,
              transform: `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px) scale(${view.scale})`,
            }
          : undefined
      }
    >
      {source.previewSrc && full !== "loaded" && preview !== "failed" && (
        <img
          src={source.previewSrc}
          alt=""
          draggable={false}
          className={cn(fit, preview !== "loaded" && "opacity-0")}
          onLoad={(event) => layer.onPreviewLoad(event.currentTarget)}
          onError={layer.onPreviewError}
        />
      )}
      {/* The original loads only once the preview is there (or missing), so they do not compete for bandwidth. */}
      {(!source.previewSrc || preview !== "loading") && full !== "failed" && (
        <img
          src={source.src}
          alt={source.alt}
          draggable={false}
          className={cn(fit, full !== "loaded" && "opacity-0")}
          style={pixelated ? { imageRendering: "pixelated" } : undefined}
          onLoad={(event) => layer.onFullLoad(event.currentTarget)}
          onError={layer.onFullError}
        />
      )}
    </div>
  );
  return clip === undefined ? (
    content
  ) : (
    <div className="absolute inset-0" style={{ clipPath: clip }}>
      {content}
    </div>
  );
}
