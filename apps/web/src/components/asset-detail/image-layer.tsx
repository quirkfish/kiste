import { useState } from "react";
import { isPixelated, previewSize, type Size, type View } from "@/lib/image-view";
import { cn } from "@/lib/utils";

/** Ladestand eines `<img>`. */
type Load = "loading" | "loaded" | "failed";

/** Ein Bild, dessen Abmessungen unbekannt bleiben (z. B. SVG ohne Größe), bekommt diese Fläche; angezeigt wird sie nie. */
const FALLBACK_SIZE: Size = { width: 512, height: 512 };

const naturalSize = (img: HTMLImageElement): Size | undefined =>
  img.naturalWidth > 0 && img.naturalHeight > 0
    ? { width: img.naturalWidth, height: img.naturalHeight }
    : undefined;

/** Ein Bild für `ImageDisplay`: die Adressen, die Abmessungen laut Metadaten und der Alternativtext. */
export type ImageSource = {
  /** Das Bild in voller Auflösung. */
  src: string;
  /** Kleinere Fassung: Sie wird zuerst geladen und gezeigt, das Original erst danach (große PNGs). */
  previewSrc?: string;
  /** Abmessungen des Originals, wenn bekannt (z. B. aus den Metadaten); sonst gelten die des geladenen Bildes. */
  width?: number;
  height?: number;
  alt: string;
  /** Vektorbild (SVG): bleibt auch stark vergrößert geglättet. */
  vector?: boolean;
};

/**
 * Ladestand und Maße eines Bildes (erst Vorschau, dann Original). Ohne `source` ruht der Hook, damit eine
 * Komponente ihn für ein Bild aufrufen kann, das es nur manchmal gibt. Beginnt bei einer neuen `src` neu, wenn
 * die Komponente mit `key` neu gemountet wird.
 */
export function useImageLayer(source: ImageSource | undefined) {
  const [preview, setPreview] = useState<Load>("loading");
  const [full, setFull] = useState<Load>("loading");
  const [previewNatural, setPreviewNatural] = useState<Size>();
  const [fullNatural, setFullNatural] = useState<Size>();
  const [sizeGuessed, setSizeGuessed] = useState(false);

  // Maßgeblich ist, was der Browser darstellt (mit EXIF-Drehung); davor die Vorschau auf der Fläche des Originals.
  const declared =
    source?.width && source.height ? { width: source.width, height: source.height } : undefined;
  return {
    preview,
    full,
    size: fullNatural ?? (previewNatural ? previewSize(previewNatural, declared) : declared),
    /** Die Maße sind nur eine Annahme für die Fläche (SVG ohne Größe): Sie gehören nicht in die Anzeige. */
    sizeGuessed,
    /** Ist schon etwas zu sehen (Vorschau oder Original)? */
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
 * Das Bild auf der Fläche `canvas`, in der Lage `view` im Rahmen. Mit `contain` behält es sein Seitenverhältnis
 * und liegt mittig auf der Fläche (zwei Bilder verschiedener Form teilen sich eine); `clip` schneidet es zu
 * (CSS `clip-path` in Rahmen-Koordinaten). Ohne `placement` ist es unsichtbar, lädt aber schon.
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
  // Pixel je Bildpixel auf dem Bildschirm: Ein kleineres Bild auf einer größeren Fläche ist stärker vergrößert.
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
      {/* Das Original lädt erst, wenn die Vorschau da ist (oder fehlt): Sie soll nicht mit ihm um die Leitung konkurrieren. */}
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
