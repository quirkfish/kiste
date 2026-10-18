import { cn } from "cn";
import { ContrastIcon, MaximizeIcon, MinusIcon, PlusIcon, ScalingIcon } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { useTranslation } from "react-i18next";
import { useImageGestures } from "@/components/asset-detail/use-image-gestures";
import { useImageView } from "@/components/asset-detail/use-image-view";
import { Button } from "@/components/ui/button";
import {
  isActualSize,
  isPixelated,
  MAX_SCALE,
  previewSize,
  type Size,
  ZOOM_STEP,
} from "@/lib/image-view";

/** Ladestand eines `<img>`. */
type Load = "loading" | "loaded" | "failed";

/** Ein Bild, dessen Abmessungen unbekannt bleiben (z. B. SVG ohne Größe), bekommt diese Fläche. */
const FALLBACK_SIZE: Size = { width: 512, height: 512 };
/** Größe des Rahmens: hoch genug zum Betrachten, aber nie höher als der Bildschirm. */
export const STAGE_SIZE = "h-[min(70dvh,48rem)] min-h-72";
/** Kantenlänge eines Schachbrett-Quadrats in Bildschirmpixeln, unabhängig vom Zoom. */
const CHECKER = 8;

const naturalSize = (img: HTMLImageElement): Size | undefined =>
  img.naturalWidth > 0 && img.naturalHeight > 0
    ? { width: img.naturalWidth, height: img.naturalHeight }
    : undefined;

/**
 * Knopf der Werkzeugleiste; `label` ist Name und Tooltip, `hint` die Taste dazu. Mit `pressed` ist er ein
 * Schalter: Der Zustand steht in `aria-pressed` und zeigt sich als ausgefüllter Knopf.
 */
function ToolButton({
  label,
  hint,
  pressed,
  ...props
}: { label: string; hint?: string; pressed?: boolean } & Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "aria-pressed"
>) {
  return (
    <Button
      type="button"
      variant={pressed ? "default" : "outline"}
      size="icon-sm"
      aria-label={label}
      aria-pressed={pressed}
      title={hint ? `${label} (${hint})` : label}
      {...props}
    />
  );
}

export type ImageDisplayProps = {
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
 * Bild mit Zoom, Verschieben, Transparenz-Schachbrett und Anzeige von Größe und Zoomstufe. Es kennt nur
 * Adressen und Abmessungen, nicht das Asset; der Vergleich von Versionen kann es ebenso verwenden. Bei
 * einer neuen `src` mit `key` neu beginnen. Bilder sind immer ein `<img>`, nie ein Dokument (N-4).
 */
export function ImageDisplay({ src, previewSrc, width, height, alt, vector }: ImageDisplayProps) {
  const { t, i18n } = useTranslation();
  const [preview, setPreview] = useState<Load>("loading");
  const [full, setFull] = useState<Load>("loading");
  const [previewNatural, setPreviewNatural] = useState<Size>();
  const [fullNatural, setFullNatural] = useState<Size>();
  const [dark, setDark] = useState(false);

  // Maßgeblich ist, was der Browser darstellt (mit EXIF-Drehung); davor die Vorschau auf der Fläche des Originals.
  const declared = width && height ? { width, height } : undefined;
  const image = fullNatural ?? (previewNatural ? previewSize(previewNatural, declared) : declared);
  const imageView = useImageView(image);
  const gestures = useImageGestures(imageView);
  const { view, isFit, canPan } = imageView;
  const scale = view?.scale ?? 1;
  const position = view && `translate(${Math.round(view.x)}px, ${Math.round(view.y)}px)`;

  const number = new Intl.NumberFormat(i18n.resolvedLanguage);
  const percent = new Intl.NumberFormat(i18n.resolvedLanguage, { style: "percent" });
  const message =
    full === "failed"
      ? t(preview === "loaded" ? "viewer.image.fullFailed" : "viewer.image.failed")
      : undefined;
  const status =
    full === "loading"
      ? t(preview === "loaded" ? "viewer.image.loadingFull" : "common.loading")
      : undefined;

  return (
    <section aria-label={t("viewer.image.label")} className="grid gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <div className="flex items-center gap-1">
          <ToolButton
            label={t("viewer.image.zoomOut")}
            hint="-"
            disabled={isFit}
            onClick={() => imageView.zoomBy(1 / ZOOM_STEP)}
          >
            <MinusIcon />
          </ToolButton>
          <span className="min-w-12 text-center tabular-nums">{percent.format(scale)}</span>
          <ToolButton
            label={t("viewer.image.zoomIn")}
            hint="+"
            disabled={scale >= MAX_SCALE}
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
        {image && (
          <span className="ml-auto text-muted-foreground tabular-nums">
            {number.format(Math.round(image.width))} × {number.format(Math.round(image.height))} px
          </span>
        )}
      </div>

      {/* Der Rahmen nimmt Tasten, Rad und Ziehen an. Passt das Bild hinein, bleibt das senkrechte Wischen auf dem Handy beim Scrollen der Seite. */}
      <div
        ref={imageView.stage}
        role="application"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: eigenes Bedienelement; es muss den Fokus bekommen, um Tasten anzunehmen
        tabIndex={0}
        aria-label={t("viewer.image.stage", { name: alt })}
        aria-keyshortcuts="+ - 0 1 ArrowLeft ArrowRight ArrowUp ArrowDown"
        data-checker={dark ? "dark" : "light"}
        className={cn(
          STAGE_SIZE,
          "relative select-none overflow-hidden rounded-xl border bg-muted/40 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
          canPan && (gestures.dragging ? "cursor-grabbing" : "cursor-grab"),
        )}
        style={{ touchAction: canPan ? "none" : "pan-y" }}
        {...gestures.props}
      >
        {/* Das Schachbrett liegt nur unter dem Bild, in Bildschirmgröße (nicht mitskaliert). */}
        {view && image && (preview === "loaded" || full === "loaded") && (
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
        <div
          className={cn("absolute top-0 left-0 origin-top-left", !(view && image) && "invisible")}
          style={
            view && image
              ? {
                  width: image.width,
                  height: image.height,
                  transform: `${position} scale(${view.scale})`,
                }
              : undefined
          }
        >
          {previewSrc && full !== "loaded" && preview !== "failed" && (
            <img
              src={previewSrc}
              alt=""
              draggable={false}
              className={cn(
                "absolute inset-0 size-full max-w-none",
                preview !== "loaded" && "opacity-0",
              )}
              onLoad={(event) => {
                setPreviewNatural(naturalSize(event.currentTarget));
                setPreview("loaded");
              }}
              onError={() => setPreview("failed")}
            />
          )}
          {/* Das Original lädt erst, wenn die Vorschau da ist (oder fehlt): Sie soll nicht mit ihm um die Leitung konkurrieren. */}
          {(!previewSrc || preview !== "loading") && full !== "failed" && (
            <img
              src={src}
              alt={alt}
              draggable={false}
              className={cn(
                "absolute inset-0 size-full max-w-none",
                full !== "loaded" && "opacity-0",
              )}
              style={isPixelated(scale) && !vector ? { imageRendering: "pixelated" } : undefined}
              onLoad={(event) => {
                setFullNatural(naturalSize(event.currentTarget) ?? declared ?? FALLBACK_SIZE);
                setFull("loaded");
              }}
              onError={() => setFull("failed")}
            />
          )}
        </div>
      </div>
      {message && (
        <p role="alert" className="text-destructive text-sm">
          {message}
        </p>
      )}
      {status && (
        <p role="status" className="text-muted-foreground text-sm">
          {status}
        </p>
      )}
    </section>
  );
}
