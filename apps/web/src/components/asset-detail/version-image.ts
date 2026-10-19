import type { Asset, RenditionList, Version } from "@kiste/api";
import { blobUrl, fileUrl } from "@/api";
import type { ImageSource } from "@/components/asset-detail/image-layer";
import { imageSize, isSvg, viewableImage } from "@/lib/version-info";

/** Das Thumbnail, das vor dem Original erscheint (`thumb-1024`: scharf genug zum Einpassen, klein genug zum schnellen Laden). */
export const previewOf = (renditions?: RenditionList) => {
  const rendition = renditions?.items.find((item) => item.kind === "thumb-1024");
  return rendition && blobUrl(rendition.sha256);
};

/**
 * Das Bild der Version für `ImageDisplay`; `undefined`, wenn die Hauptdatei kein Bild ist, das der Browser darstellt.
 * `alt` benennt es (Standard: der Name des Assets).
 */
export function versionImage(
  asset: Asset,
  version: Version,
  preview: string | undefined,
  alt = asset.name,
): ImageSource | undefined {
  const file = viewableImage(version);
  if (!file) return undefined;
  const vector = isSvg(file.mime);
  const size = imageSize(version);
  return {
    src: fileUrl(asset.id, version.number, file.path),
    // SVG ist klein und skaliert verlustfrei: Ein gerastertes Thumbnail davor wäre nur ein Flackern.
    previewSrc: vector ? undefined : preview,
    width: size?.width,
    height: size?.height,
    alt,
    vector,
  };
}
