import type { Asset, Version } from "@quirkfish/kiste-api";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { blobUrl, fileUrl, renditionsQuery } from "@/api";
import { PinDot } from "@/components/pins/pin-marker";
import type { PointAnchor } from "@/lib/pins";
import { viewableImage } from "@/lib/version-info";

/** Edge length of the snippet in pixels (`size-14`). */
const SIZE = 56;
/** How wide the image is inside the snippet: it shows a good quarter of its width around the spot. */
const IMAGE_WIDTH = 200;

/** The thumbnails the snippet is made from, sharper first. */
const THUMBS = ["thumb-1024", "thumb-256"];

/**
 * Snippet of a point's spot in its version's image (F-53): 56 px, the image shifted via CSS so the point is centred,
 * with the marker on top. It comes from the thumbnail, otherwise from the main file (an SVG has none); renditions are
 * awaited so no large original loads before the thumbnail. Visual only: name and location are in the thread's header.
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
  // Percentages in `translate` refer to the image itself: that way the snippet does not need its aspect ratio.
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
