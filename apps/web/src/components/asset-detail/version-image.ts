import type { ImageSource } from "@/components/asset-detail/image-layer";
import type { ViewerAsset, ViewerVersion } from "@/components/asset-detail/viewer";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";
import { imageSize, isSvg, viewableImage } from "@/lib/version-info";

/** Das Thumbnail, das vor dem Original erscheint (`thumb-1024`: scharf genug zum Einpassen, klein genug zum schnellen Laden). */
export const previewOf = (source: AssetSource, renditions?: SourceRenditionList) => {
  const rendition = renditions?.items.find((item) => item.kind === "thumb-1024");
  return rendition && source.renditionUrl(rendition);
};

/**
 * Das Bild der Version für `ImageDisplay`; `undefined`, wenn die Hauptdatei kein Bild ist, das der Browser darstellt.
 * Die Adresse kommt aus `source`; `alt` benennt es (Standard: der Name des Assets).
 */
export function versionImage(
  source: AssetSource,
  asset: Pick<ViewerAsset, "name">,
  version: ViewerVersion,
  preview: string | undefined,
  alt = asset.name,
): ImageSource | undefined {
  const file = viewableImage(version);
  if (!file) return undefined;
  const vector = isSvg(file.mime);
  const size = imageSize(version);
  return {
    src: source.fileUrl(file.path),
    // SVG ist klein und skaliert verlustfrei: Ein gerastertes Thumbnail davor wäre nur ein Flackern.
    previewSrc: vector ? undefined : preview,
    width: size?.width,
    height: size?.height,
    alt,
    vector,
  };
}
