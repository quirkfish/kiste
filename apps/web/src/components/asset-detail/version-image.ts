import type { ImageSource } from "@/components/asset-detail/image-layer";
import type { ViewerAsset, ViewerVersion } from "@/components/asset-detail/viewer";
import type { AssetSource, SourceRenditionList } from "@/lib/asset-source";
import { imageSize, isSvg, viewableImage } from "@/lib/version-info";

/** The thumbnail shown before the original (`thumb-1024`: sharp enough to fit, small enough to load fast). */
export const previewOf = (source: AssetSource, renditions?: SourceRenditionList) => {
  const rendition = renditions?.items.find((item) => item.kind === "thumb-1024");
  return rendition && source.renditionUrl(rendition);
};

/**
 * The version's image for `ImageDisplay`; `undefined` if the main file is not an image the browser can display.
 * The URL comes from `source`; `alt` names it (default: the asset name).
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
    // SVG is small and scales losslessly: a rasterized thumbnail before it would only flicker.
    previewSrc: vector ? undefined : preview,
    width: size?.width,
    height: size?.height,
    alt,
    vector,
  };
}
