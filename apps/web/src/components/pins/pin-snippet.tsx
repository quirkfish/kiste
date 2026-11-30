import type { Asset, Version } from "@kiste/api";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { PinDot } from "@/components/pins/pin-marker";
import type { PointAnchor } from "@/lib/pins";
import { viewableImage } from "@/lib/version-info";

/** Kantenlänge des Ausschnitts in Pixeln (`size-14`). */
const SIZE = 56;
/** So breit steht das Bild im Ausschnitt: Er zeigt gut ein Viertel seiner Breite um die Stelle. */
const IMAGE_WIDTH = 200;

/** Die Thumbnails, aus denen der Ausschnitt entsteht, das schärfere zuerst. */
const THUMBS = ["thumb-1024", "thumb-256"];

/**
 * Ausschnitt der Stelle eines Punktes im Bild seiner Version (F-53): 56 px, das Bild per CSS so verschoben, dass der
 * Punkt in der Mitte liegt, darauf der Marker. Er kommt aus dem Thumbnail, sonst aus der Hauptdatei (ein SVG hat keins);
 * die Renditions werden abgewartet, damit kein großes Original vor dem Thumbnail geladen wird. Nur ein Bild für die
 * Augen: Namen und Ort stehen in der Kopfzeile des Threads.
 */
export function PinSnippet({
  asset,
  version,
  anchor,
  number,
  state,
}: {
  asset: Asset;
  version: Version;
  anchor: PointAnchor;
  number: number;
  state: "open" | "resolved";
}) {
  const { t } = useTranslation();
  const file = viewableImage(version);
  const renditions = useQuery({ ...renditionsQuery(asset.id, version.number), enabled: !!file });
  if (!file) return null;
  const thumb = THUMBS.map((kind) =>
    renditions.data?.items.find((item) => item.kind === kind),
  ).find(Boolean);
  const src = renditions.isPending
    ? undefined
    : thumb
      ? blobUrl(thumb.sha256)
      : fileUrl(asset.id, version.number, file.path);
  // Prozent beziehen sich im `translate` auf das Bild selbst: So braucht der Ausschnitt dessen Seitenverhältnis nicht.
  const percent = (value: number) => Math.round(value * 1e4) / 100;
  const middle = SIZE / 2;

  return (
    <span
      data-slot="pin-snippet"
      aria-hidden
      title={t("pins.snippet", { number: version.number })}
      className="relative block size-14 shrink-0 overflow-hidden rounded-lg border bg-secondary"
    >
      {src && (
        <img
          src={src}
          alt=""
          draggable={false}
          loading="lazy"
          decoding="async"
          className="absolute top-0 left-0 max-w-none"
          style={{
            width: IMAGE_WIDTH,
            transform: `translate(calc(${middle}px - ${percent(anchor.x)}%), calc(${middle}px - ${percent(anchor.y)}%))`,
          }}
        />
      )}
      <PinDot
        number={number}
        state={state}
        size="xs"
        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
      />
    </span>
  );
}
